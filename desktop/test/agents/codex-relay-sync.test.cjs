const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { CodexDesktopSessions, historyMessages } = require('../../src/agents/codex-desktop-sessions.cjs')
const { CodexRelaySync } = require('../../src/agents/codex-relay-sync.cjs')
const { readCodexHistory } = require('../../src/agents/codex-history-client.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-relay-sync-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const runtime = { home: root, executable: path.join(root, 'codex.exe'), source: 'relay', paginated: true, provider: 'relay' }
  const workspace = { state: { groups: [], messages: [], sessions: {}, sessionMeta: {} }, commits: 0,
    sessionKey: id => `session:${id}`, isGroupBusy: () => false }
  workspace.conversations = { commit(fn) { workspace.commits++; fn(workspace.state) } }
  const sessions = new CodexDesktopSessions({ getWorkspace: () => workspace, storagePath: path.join(root, 'links.json'), writerBusy: async () => false })
  const entries = [1, 2].map((_, i) => ({ id: randomUUID(), name: `Native ${i}`, cwd: root,
    updatedAt: 1700000000000 + i, createdAt: 1600000000000, fingerprint: `initial:${i}`, modelProvider: 'relay' }))
  return { root, runtime, workspace, sessions, entries }
}

test('automatic discovery batches metadata without loading history, survives restart and respects local deletion/renaming', t => {
  const f = fixture(t)
  f.sessions.readHistory = () => { throw new Error('History must stay lazy') }
  f.sessions.reconcile(f.runtime, f.entries)
  assert.equal(f.workspace.state.groups.length, 2)
  assert.equal(f.workspace.commits, 1)
  assert.equal(f.workspace.state.messages.length, 0)
  assert.ok(f.workspace.state.groups.every(g => !g.allowWrite && g.codexDesktopThreadId))
  const original = f.workspace.state.groups.map(g => g.id)
  f.sessions.reconcile(f.runtime, f.entries)
  assert.equal(f.workspace.commits, 1)
  f.entries[0].name = 'Renamed in VS Code'
  f.sessions.reconcile(f.runtime, f.entries)
  assert.equal(f.workspace.state.groups[0].name, 'Renamed in VS Code')
  f.workspace.state.groups[0].name = 'My own alias'
  f.entries[0].name = 'Another native name'
  f.workspace.state.groups.pop()
  const restored = new CodexDesktopSessions({ getWorkspace: () => f.workspace, storagePath: f.sessions.storagePath })
  restored.reconcile(f.runtime, f.entries)
  assert.deepEqual(f.workspace.state.groups.map(g => g.id), [original[0]])
  assert.equal(f.workspace.state.groups[0].name, 'My own alias')
})

test('a read-only refresh imports external progress while the native writer is busy and replaces progress with the final answer', async t => {
  const f = fixture(t)
  f.sessions.reconcile(f.runtime, f.entries)
  const id = f.workspace.state.groups[0].id
  f.sessions.writerBusy = async () => true
  let turn = { id: 't', status: 'inProgress', items: [
    { id: 'q', type: 'userMessage', content: [{ type: 'text', text: 'Question' }] },
    { id: 'p', type: 'agentMessage', phase: 'commentary', text: 'Checking files' },
  ] }
  let reads = 0
  f.sessions.readHistory = async () => { reads++; return { thread: { id: f.entries[0].id, cwd: f.root, turns: [turn] }, nextCursor: 'older' } }
  const [one, two] = await Promise.all([f.sessions.refresh(id), f.sessions.refresh(id)])
  assert.equal(reads, 1)
  assert.equal(one.running, true)
  assert.equal(two.hasEarlier, true)
  assert.equal(f.workspace.state.messages.at(-1).trace.status, 'running')
  assert.equal(f.workspace.state.messages.at(-1).trace.steps[0].summary, 'Checking files')
  turn = { ...turn, status: 'completed', items: [...turn.items, { id: 'a', type: 'agentMessage', text: 'Final answer' }] }
  f.sessions.writerBusy = async () => false
  assert.equal((await f.sessions.refresh(id)).running, false)
  assert.deepEqual(f.workspace.state.messages.map(m => m.content), ['Question', 'Final answer'])
  assert.equal(f.sessions.links[id].historyLoaded, true)
  assert.equal(f.workspace.state.groups[0].updatedAt, new Date(f.entries[0].updatedAt).toISOString())
})

test('background catalogue follows new conversations but hydrates only viewed desktop/mobile groups', async t => {
  const f = fixture(t)
  let reads = 0
  f.sessions.readHistory = async (_runtime, _action, options) => {
    reads++; return { thread: { id: options.threadId, cwd: f.root, turns: [] } }
  }
  const viewed = []
  const sync = new CodexRelaySync({ sessions: f.sessions, runtimes: async () => [f.runtime],
    viewedGroups: () => viewed, readIndex: async () => ({ data: f.entries }) })
  t.after(() => sync.close())
  sync.closed = false
  await sync.tick()
  assert.equal(f.workspace.state.groups.length, 2)
  assert.equal(reads, 0)
  viewed.push(f.workspace.state.groups[1].id)
  await sync.tick()
  assert.equal(reads, 1)
  await sync.tick()
  assert.equal(reads, 1)
  f.entries[1].fingerprint = 'changed'
  await sync.tick()
  assert.equal(reads, 2)
  assert.equal(f.workspace.state.messages.length, 0)
})

test('closing sync during an outstanding catalogue request prevents late workspace mutation', async t => {
  const f = fixture(t)
  let release
  const sync = new CodexRelaySync({ sessions: f.sessions, runtimes: async () => [f.runtime],
    readIndex: () => new Promise(resolve => { release = resolve }) })
  sync.closed = false
  const pending = sync.tick()
  await new Promise(resolve => setImmediate(resolve))
  sync.close(); release({ data: f.entries }); await pending
  assert.equal(f.workspace.state.groups.length, 0)
})

test('native index worker reads current names and revisions without launching a CLI or modifying the native database', async t => {
  const f = fixture(t)
  const { DatabaseSync } = require('node:sqlite')
  const databasePath = path.join(f.root, 'state_5.sqlite')
  const file = path.join(f.root, 'sessions', 'rollout.jsonl')
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, 'metadata-only')
  const db = new DatabaseSync(databasePath)
  db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, updated_at INTEGER, title TEXT, name TEXT, archived INTEGER, model_provider TEXT)')
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(f.entries[0].id, file, f.root, 1, 'First question', 'Native alias', 0, 'relay')
  db.close()
  const before = fs.readFileSync(databasePath)
  const result = await readCodexHistory(f.runtime, 'index')
  assert.equal(result.data.length, 1)
  assert.equal(result.data[0].name, 'Native alias')
  assert.equal(result.data[0].file, file)
  assert.ok(result.data[0].fingerprint)
  assert.ok(fs.readFileSync(databasePath).equals(before))
})
