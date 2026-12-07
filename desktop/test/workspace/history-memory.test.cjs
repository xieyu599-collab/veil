const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { searchHistory, attachHistory } = require('../../src/workspace/history-memory.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture } = require('../support/local-workspace-test-helpers.cjs')

function setup(t) {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const workspace = { storagePath: options.storagePath, state: {
    groups: [{ id: 'arm', name: '机械臂' }, { id: 'private', name: 'Private' }],
    messages: [
      { id: 'decision', groupId: 'arm', role: 'user', content: '机械臂决定使用 ESP32，STM32 仅为备选。' },
      { id: 'secret', groupId: 'private', role: 'user', content: 'ESP32 unrelated private data' },
      { id: 'system', groupId: 'arm', role: 'system', content: 'ESP32 diagnostics' },
    ],
  } }
  return workspace
}
const search = (workspace, query = '机械臂 ESP32') => searchHistory(workspace, { groupIds: ['arm'], query })
const context = hits => ({ groupIds: ['arm'], references: hits.map(({ id, hash }) => ({ id, hash })) })

test('unchanged searches do not rewrite the index, while edits and deletions invalidate cached sources', t => {
  const workspace = setup(t)
  search(workspace)
  const { DatabaseSync } = require('node:sqlite'), path = require('node:path')
  const observer = new DatabaseSync(path.join(path.dirname(workspace.storagePath), 'veil-private', 'history-index.sqlite'))
  try {
    const version = () => observer.prepare('PRAGMA data_version').get().data_version
    const before = version()
    search(workspace); search(workspace)
    assert.equal(version(), before)
    workspace.state.messages[0].content = '现在改用 RP2040。'
    assert.equal(search(workspace, 'RP2040').length, 1)
    assert.notEqual(version(), before)
    workspace.state.messages = []
    assert.equal(search(workspace, 'RP2040').length, 0)
    assert.equal(observer.prepare('SELECT count(*) n FROM history_sources').get().n, 0)
  } finally { observer.close() }
})

test('searches Chinese and English within explicit scope and persists a rebuildable index', t => {
  const workspace = setup(t)
  assert.deepEqual(search(workspace).map(hit => hit.messageId), ['decision'])
  assert.deepEqual(search(workspace, '机械').map(hit => hit.messageId), ['decision'])
  assert.deepEqual(search(workspace, '" OR *').map(hit => hit.messageId), [])
  assert.throws(() => searchHistory(workspace, { groupIds: [], query: 'ESP32' }), /SCOPE_INVALID/)
  assert.throws(() => searchHistory(workspace, { groupIds: ['missing'], query: 'ESP32' }), /SCOPE_INVALID/)
  const { DatabaseSync } = require('node:sqlite')
  const path = require('node:path')
  const db = new DatabaseSync(path.join(path.dirname(workspace.storagePath), 'veil-private', 'history-index.sqlite'))
  assert.ok(db.prepare('SELECT count(*) AS count FROM history').get().count >= 2)
  db.close()
})

test('indexes late portions of long messages, removes stale content, and redacts recognized secrets', t => {
  const workspace = setup(t)
  workspace.state.messages[0].content = 'x '.repeat(2000) + '末尾机械臂 password=super-secret'
  const hit = search(workspace, '末尾机械臂')[0]
  assert.ok(hit.start > 0)
  assert.ok(!hit.text.includes('super-secret'))
  const chosen = context([hit])
  workspace.state.messages[0].content = '替换为 STM32'
  assert.throws(() => attachHistory(workspace, { text: '继续', historyContext: chosen }), /SOURCE_CHANGED/)
  assert.equal(search(workspace, 'ESP32').length, 0)
  const updated = search(workspace, 'STM32')
  assert.equal(updated.length, 1)
  workspace.state.messages = []
  assert.equal(search(workspace, 'STM32').length, 0)
  assert.throws(() => attachHistory(workspace, { text: '继续', historyContext: context(updated) }), /SOURCE_CHANGED/)
})

test('reconstructs selected source text in main, rejects forged scope and prevents silent truncation', t => {
  const workspace = setup(t)
  const hits = search(workspace)
  const plain = { text: '继续工作' }
  assert.equal(attachHistory(workspace, plain), plain)
  const linked = attachHistory(workspace, { ...plain, historyContext: context(hits) })
  assert.match(linked.text, /机械臂决定使用 ESP32/)
  assert.match(linked.text, /"messageId":"decision"/)
  assert.doesNotMatch(linked.text, /unrelated private data/)
  assert.equal(linked.historyContext, undefined)
  workspace.state.messages.push({ id: 'copy', groupId: 'arm', role: 'user', content: linked.text })
  assert.deepEqual(search(workspace, 'ESP32').map(hit => hit.messageId), ['decision'])
  assert.throws(() => attachHistory(workspace, { ...plain, historyContext: { ...context(hits), groupIds: ['private'] } }), /SOURCE_CHANGED/)
  assert.throws(() => attachHistory(workspace, { text: 'x'.repeat(20000), historyContext: context(hits) }), /CONTEXT_TOO_LONG/)
})

test('normal Agent send stores and delivers the selected evidence, without implicitly sharing other histories', async t => {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const calls = []
  options.runAgent = async (_agent, prompt) => { calls.push(prompt); return { text: 'Done', outcome: 'completed' } }
  const workspace = new LocalWorkspace(options)
  await workspace.refreshAgents()
  const origin = workspace.createGroup({ name: 'Origin', agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex' })
  const destination = workspace.createGroup({ name: 'Destination', agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex' })
  workspace.addMessage(origin.id, 'user', 'Unique history ESP32 decision')
  const hits = searchHistory(workspace, { query: 'ESP32', groupIds: [origin.id] })
  await workspace.sendMessage({ groupId: destination.id, text: 'Continue', targetKinds: ['codex'], mode: 'manual',
    historyContext: { groupIds: [origin.id], references: hits.map(({ id, hash }) => ({ id, hash })) } })
  assert.ok(calls.some(prompt => prompt.includes('Unique history ESP32 decision')))
  assert.ok(workspace.state.messages.some(m => m.groupId === destination.id && m.role === 'user' && m.content.includes('veil-history-context')))
  const clean = workspace.createGroup({ name: 'Clean', agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex' })
  await workspace.sendMessage({ groupId: clean.id, text: 'Hello', targetKinds: ['codex'], mode: 'manual' })
  assert.ok(!calls.at(-1).includes('Unique history ESP32 decision'))
})

test('historical Agent names cannot change the current explicit assignment', async t => {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const kinds = []
  options.runAgent = async agent => { kinds.push(agent.kind); return { text: 'Reviewed', outcome: 'completed' } }
  const workspace = new LocalWorkspace(options)
  await workspace.refreshAgents()
  const origin = workspace.createGroup({ name: 'Origin', agentKinds: ['codex'] })
  const destination = workspace.createGroup({ name: 'Team', agentKinds: ['codex', 'hermes'] })
  workspace.addMessage(origin.id, 'user', '曾建议 hermes 修复代码，最终选 ESP32')
  const hits = searchHistory(workspace, { query: 'ESP32', groupIds: [origin.id] })
  await workspace.sendMessage({ groupId: destination.id, text: 'codex 检查代码', targetKinds: ['codex'],
    mode: 'manual', historyContext: { groupIds: [origin.id], references: hits.map(({ id, hash }) => ({ id, hash })) } })
  assert.deepEqual(kinds, ['codex'])
})
