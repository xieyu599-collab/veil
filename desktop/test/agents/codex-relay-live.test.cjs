const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { randomUUID } = require('node:crypto')
const { CodexRelaySync } = require('../../src/agents/codex-relay-sync.cjs')
const { CodexDesktopSessions } = require('../../src/agents/codex-desktop-sessions.cjs')
const { readCodexHistory } = require('../../src/agents/codex-history-client.cjs')
const { VeilMobileService } = require('../../src/remote/mobile-service.cjs')

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-live-relay-'))
  const threadId = randomUUID(), turnId = randomUUID()
  fs.mkdirSync(path.join(home, 'sessions'))
  const file = path.join(home, 'sessions', `rollout-${threadId}.jsonl`)
  const line = (type, payload) => JSON.stringify({ type, payload, timestamp: new Date().toISOString() }) + '\n'
  const append = (type, payload) => fs.appendFileSync(file, line(type, payload))
  fs.writeFileSync(file, line('session_meta', { id: threadId, cwd: home }))
  append('event_msg', { type: 'task_started', turn_id: turnId })
  append('event_msg', { type: 'user_message', message: 'Check the video' })
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return { home, file, threadId, turnId, line, append, runtime: { home, executable: 'unused', source: 'relay', provider: 'relay', paginated: true } }
}

test('continuous file changes keep an earlier deadline instead of postponing every read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  let changed, reads = 0
  const sync = new CodexRelaySync({ sessions: { observedGroups: () => [] }, runtimes: async () => [],
    watchFn: (_root, _options, fn) => { changed = fn; return { close() {}, on() {} } } })
  t.after(() => sync.close())
  sync.closed = false; sync.sync = async () => { reads++ }
  sync.watch([{ home: 'fixture' }])
  sync.schedule(15000)
  changed('change', 'sessions/thread.jsonl')
  for (let i = 0; i < 7; i++) { t.mock.timers.tick(100); changed('change', 'sessions/thread.jsonl') }
  assert.equal(reads, 0)
  t.mock.timers.tick(100)
  assert.equal(reads, 1)
  await sync.pending
})

test('incremental public tail handles partial lines, tool lifecycle, abort, completion and private fields', async t => {
  const f = fixture(t)
  let cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId })
  const before = cursor.offset
  const message = f.line('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Reading the video' })
  fs.appendFileSync(f.file, message.slice(0, -1))
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.offset, before)
  fs.appendFileSync(f.file, '\n')
  f.append('response_item', { type: 'reasoning', content: [{ text: 'PRIVATE_REASONING_SENTINEL' }], encrypted_content: 'ENCRYPTED_SENTINEL' })
  f.append('response_item', { type: 'function_call', call_id: 'tool', name: 'shell', arguments: 'PRIVATE_INPUT_SENTINEL' })
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.turns[0].status, 'inProgress')
  assert.equal(cursor.turns[0].items.at(-1).status, 'inProgress')
  assert.doesNotMatch(JSON.stringify(cursor), /PRIVATE_|ENCRYPTED_/)
  f.append('response_item', { type: 'function_call_output', call_id: 'tool', output: 'Read successful; token=synthetic-secret' })
  f.append('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'Video checked' })
  f.append('event_msg', { type: 'task_complete', turn_id: f.turnId })
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.turns[0].status, 'completed')
  assert.equal(cursor.turns[0].items.filter(i => i.id === 'live-tool-tool').length, 1)
  assert.equal(cursor.turns[0].items.find(i => i.id === 'live-tool-tool').status, 'completed')
  assert.doesNotMatch(JSON.stringify(cursor), /synthetic-secret/)
  const next = randomUUID()
  f.append('event_msg', { type: 'task_started', turn_id: next })
  f.append('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Checking another step' })
  f.append('event_msg', { type: 'turn_aborted', turn_id: next })
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.turns.at(-1).status, 'interrupted')
  assert.ok(cursor.turns.at(-1).items.some(i => i.text === 'Checking another step'))
  await assert.rejects(readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: randomUUID() }), /UNAVAILABLE/)
})

test('phone receives changing external progress before task completion despite a stale interrupted native snapshot', { timeout: 20000 }, async t => {
  const f = fixture(t)
  const workspace = new EventEmitter()
  Object.assign(workspace, { state: { groups: [], messages: [], sessions: {}, sessionMeta: {} }, preparingRuns: new Map(), activeRuns: new Map(),
    isGroupBusy: () => false, sessionKey: id => 'session:' + id,
    snapshot: () => ({ ...workspace.state, runs: [], runningGroupIds: [] }), emitChanged: () => workspace.emit('changed') })
  workspace.conversations = { commit(fn) { fn(workspace.state); workspace.emit('changed') } }
  let nativeReads = 0
  const sessions = new CodexDesktopSessions({ storagePath: path.join(f.home, 'links.json'), getWorkspace: () => workspace,
    writerBusy: async () => true, readHistory: async (runtime, action, options) => {
      if (action !== 'read') return readCodexHistory(runtime, action, options)
      nativeReads++
      return { thread: { id: f.threadId, cwd: f.home, turns: [{ id: f.turnId, status: 'interrupted', items: [
        { id: 'native-user', type: 'userMessage', content: [{ type: 'text', text: 'Check the video' }] },
      ] }] } }
    } })
  const catalogue = () => ({ data: [{ id: f.threadId, name: 'Video', cwd: f.home, file: f.file, fingerprint: String(fs.statSync(f.file).size), updatedAt: Date.now() }] })
  sessions.reconcile(f.runtime, catalogue().data)
  const groupId = workspace.state.groups[0].id
  const service = new VeilMobileService({ storagePath: path.join(f.home, 'mobile.json'), getWorkspace: () => workspace,
    port: 0, hydrateConversation: id => sessions.refresh(id), nativeStatus: id => sessions.status(id) })
  await service.configure({ enabled: true, accessMode: 'all', groupIds: [] })
  const pairing = service.beginPairing(), { token } = service.pair({ code: pairing.code, name: 'Live test phone' })
  const base = 'http://127.0.0.1:' + service.port, headers = { authorization: 'Bearer ' + token }
  const controller = new AbortController()
  let reader, writer
  const sync = new CodexRelaySync({ sessions, runtimes: async () => [f.runtime], readIndex: async () => catalogue(),
    viewedGroups: () => [...service.clients].map(client => client.groupId) })
  t.after(async () => { clearInterval(writer); sync.close(); controller.abort(); await reader?.cancel().catch(() => {}); await service.close() })
  await (await fetch(base + '/v1/snapshot?groupId=' + groupId, { headers })).json()
  const stream = await fetch(base + '/v1/events?groupId=' + groupId, { headers, signal: controller.signal })
  reader = stream.body.getReader()
  await reader.read() // initial ready/resync frame
  let steps = 0
  writer = setInterval(() => { steps++; f.append('event_msg', { type: 'agent_message', phase: 'commentary', message: 'External progress ' + steps }) }, 100)
  sync.start()
  let snapshot
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    await reader.read()
    snapshot = await (await fetch(base + '/v1/snapshot?groupId=' + groupId, { headers })).json()
    if (snapshot.messages.some(m => m.events.some(e => /External progress/.test(e.summary || '')))) break
  }
  assert.ok(snapshot.messages.some(m => m.events.some(e => /External progress/.test(e.summary || ''))))
  assert.equal(snapshot.running, true)
  assert.equal(snapshot.messages.filter(m => m.role === 'user').length, 1)
  const progressId = snapshot.messages.at(-1).id
  clearInterval(writer)
  f.append('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'Final external answer' })
  f.append('event_msg', { type: 'task_complete', turn_id: f.turnId })
  snapshot = await (await fetch(base + '/v1/snapshot?groupId=' + groupId, { headers })).json()
  assert.equal(snapshot.running, false)
  assert.equal(snapshot.messages.at(-1).content, 'Final external answer')
  assert.equal(snapshot.messages.at(-1).id, progressId)
  assert.equal(snapshot.messages.filter(m => m.role === 'user').length, 1)
  assert.equal(nativeReads, 0)
  sessions.writerBusy = async () => false
  assert.equal(sessions.status(groupId).hasEarlier, true)
  await sessions.earlier(groupId)
  assert.equal(nativeReads, 1)
  assert.equal(sessions.status(groupId).hasEarlier, false)
  assert.equal(workspace.state.messages.filter(m => m.role === 'user').length, 1)
  // A later native page can use different item identities for the same turn.
  // Reopening after cache eviction must not leave the previous streamed rows.
  sessions.recentHistory.clear(); sessions.liveTails.clear()
  snapshot = await (await fetch(base + '/v1/snapshot?groupId=' + groupId, { headers })).json()
  assert.equal(snapshot.messages.filter(m => m.role === 'user').length, 1)
  assert.equal(snapshot.messages.filter(m => m.content === 'Final external answer').length, 1)
})

test('oversized private records cannot stall the incremental cursor', async t => {
  const f = fixture(t)
  let cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId })
  fs.appendFileSync(f.file, f.line('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(5 * 1024 * 1024) }))
  f.append('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Still making progress' })
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.more, true)
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.turns[0].items.at(-1).text, 'Still making progress')
  assert.ok(JSON.stringify(cursor).length < 2000)
})

test('cold reads in the middle of a long turn recover public progress without task_started in the window', async t => {
  const f = fixture(t)
  f.append('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(5 * 1024 * 1024) })
  f.append('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Visible before identity marker' })
  f.append('response_item', { type: 'custom_tool_call', call_id: 'recent', name: 'exec', input: 'PRIVATE_INPUT' })
  f.append('token_usage_record', { turn_id: f.turnId, usage: {} })
  f.append('response_item', { type: 'custom_tool_call_output', call_id: 'recent', output: 'Public result' })
  let cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId })
  assert.equal(cursor.turns.at(-1).id, f.turnId)
  assert.equal(cursor.turns.at(-1).status, 'inProgress')
  assert(cursor.turns.at(-1).items.some(i => i.text === 'Visible before identity marker'))
  assert(cursor.turns.at(-1).items.some(i => i.aggregatedOutput === 'Public result'))
  assert.doesNotMatch(JSON.stringify(cursor), /PRIVATE_INPUT/)
  f.append('event_msg', { type: 'agent_message', phase: 'final_answer', message: 'Final after long turn' })
  f.append('event_msg', { type: 'task_complete', turn_id: f.turnId })
  cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId, cursor })
  assert.equal(cursor.turns.at(-1).status, 'completed')
  assert.equal(cursor.turns.at(-1).items.at(-1).text, 'Final after long turn')
})

test('native text-block results and assistant-only commentary are public, deduplicated and bounded', async t => {
  const f = fixture(t)
  f.append('response_item', { type: 'message', role: 'developer', content: [{ type: 'output_text', text: 'PRIVATE_INSTRUCTIONS' }], phase: 'commentary' })
  f.append('response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Public middle update' }] })
  f.append('event_msg', { type: 'agent_message', phase: 'commentary', message: 'Public middle update' })
  f.append('response_item', { type: 'custom_tool_call', call_id: 'array', name: 'exec', input: 'PRIVATE_ARGUMENTS' })
  f.append('response_item', { type: 'custom_tool_call_output', call_id: 'array', output: [
    { type: 'input_text', text: 'Public tool result; token=fixture-secret' },
    { type: 'image', data: 'PRIVATE_IMAGE' }, { type: 'input_text', text: 'Second result' },
  ] })
  f.append('response_item', { type: 'function_call_output', call_id: 'object', output: { content: [{ type: 'text', text: 'Public structured result' }], private: 'PRIVATE_METADATA' } })
  f.append('response_item', { type: 'custom_tool_call_output', call_id: 'bounded', output: [{ type: 'input_text', text: 'z '.repeat(5000) }] })
  const cursor = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId })
  const items = cursor.turns.at(-1).items
  assert.equal(items.filter(i => i.text === 'Public middle update').length, 1)
  assert.match(items.find(i => i.id === 'live-tool-array').aggregatedOutput, /Public tool result[\s\S]*Second result/)
  assert.equal(items.find(i => i.id === 'live-tool-object').aggregatedOutput, 'Public structured result')
  assert(items.find(i => i.id === 'live-tool-bounded').aggregatedOutput.length <= 4000)
  assert.doesNotMatch(JSON.stringify(cursor), /PRIVATE_|fixture-secret/)
})

test('paginated native user items carry client identity without duplicating their public event mirror', async t => {
  const f = fixture(t), clientId = 'c'.repeat(64)
  f.append('event_msg', { type: 'user_message', message: 'A new native message' })
  f.append('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'public-user', client_id: clientId,
    content: [{ type: 'text', text: 'A new native message' }, { type: 'image', data: 'PRIVATE_IMAGE' }] } })
  const tail = await readCodexHistory(f.runtime, 'tail', { file: f.file, threadId: f.threadId })
  const users = tail.turns[0].items.filter(i => i.content?.[0]?.text === 'A new native message')
  assert.equal(users.length, 1); assert.equal(users[0].clientId, clientId)
  assert.doesNotMatch(JSON.stringify(tail), /PRIVATE_IMAGE/)
})
