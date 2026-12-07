const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { PersonalMemory, readMemorySettings, saveMemorySettings, chunksFor, memoryHints, parseSummary, evidenceFor, extractionRequest, parseEvidenceSummary } = require('../../src/workspace/personal-memory.cjs')
const { attachHistory, searchHistory } = require('../../src/workspace/history-memory.cjs')
const { getHistorySettings } = require('../../src/workspace/history-settings.cjs')
const settings = { enabled: true, summariesEnabled: true, model: 'test:4b', excludedGroupIds: [] }

test('incremental chunks match cold rebuilds after edits, reorder, moves, renames and exclusions', () => {
  const w = { state: { groups: [{id:'a',name:'Alpha'},{id:'b',name:'Beta'}], messages: [
    {id:'1',groupId:'a',role:'user',content:'a'.repeat(2500)},
    {id:'2',groupId:'a',role:'agent',agentKind:'codex',content:'Reply'},
    {id:'3',groupId:'b',role:'user',content:'Other'},
  ] } }
  const check = (options = settings) => {
    const result = chunksFor(w, options)
    assert.deepEqual(result, chunksFor({state:structuredClone(w.state)}, options))
    return result
  }
  const first = check()
  assert.equal(check()[0], first[0], 'unchanged batches reuse hashes and chunks')
  w.state.messages[0].content = 'Edited'; check()
  w.state.messages[1].role = 'user'; w.state.messages[1].agentKind = 'hermes'; check()
  w.state.messages.reverse(); check()
  w.state.groups[0].name = 'Renamed'; check()
  w.state.messages[0].groupId = 'a'; check()
  w.state.messages.push({id:'4',groupId:'b',role:'user',content:'New'}); check()
  assert.ok(check({...settings,excludedGroupIds:['a']}).every(c=>c.groupId!=='a'))
  check()
  w.state.messages.splice(0,2); check()
  w.state.groups = []; assert.deepEqual(check(), [])
})

test('invalid batches are deferred across restarts while healthy batches make progress, then retry', async t => {
  const f = fixture(t)
  f.workspace.state.messages = Array.from({ length: 6 }, (_, i) => ({ id: 'm' + i, groupId: 'source', role: 'user', content: 'Task ' + i }))
  let now = 10000, attempts = 0
  const request = async (endpoint, options) => {
    if (endpoint === '/api/tags') return { models: [{ name: 'test:4b', digest: 'hash', size: 1 }] }
    attempts++
    if (attempts === 1) return { message: { content: 'invalid JSON' } }
    const source = JSON.parse(options.body.messages[1].content).evidence[0]
    return { message: { content: JSON.stringify({ memories: [{ kind: 'task', text: source.text, evidenceId: source.id }] }) } }
  }
  f.memory.request = request; f.memory.now = () => now
  await f.memory.save(settings); await f.memory.run()
  assert.equal(f.memory.errorCode, 'output')
  assert.equal(f.memory.get().deferredCount, 1)
  f.memory.close()
  const next = new PersonalMemory({ getWorkspace: () => f.workspace, request, now: () => now })
  t.after(() => next.close())
  await next.run()
  assert.equal(next.get().summaryCount, 1)
  await next.run()
  assert.equal(attempts, 2)
  assert.equal(next.status, 'waiting')
  now += 60001
  await next.run()
  assert.equal(next.get().summaryCount, 2)
  assert.equal(next.get().deferredCount, 0)
})

test('damaged derived storage reports a storage issue without blocking original history search', async t => {
  const f = fixture(t)
  saveMemorySettings(f.workspace, settings)
  fs.mkdirSync(path.join(f.root, 'veil-private'), { recursive: true })
  fs.writeFileSync(path.join(f.root, 'veil-private', 'memory.sqlite'), 'damaged database')
  assert.equal(f.memory.get().errorCode, 'storage')
  assert.equal(memoryHints(f.workspace).size, 0)
  assert.ok(searchHistory(f.workspace, { groupIds: ['source'], query: 'USB' }).length)
  await f.memory.run()
  assert.equal(f.memory.errorCode, 'storage')
})

test('expired failing batches do not starve new batches during the initial backfill', async t => {
  const f = fixture(t)
  f.workspace.state.messages = Array.from({ length: 9 }, (_, i) => ({ id: 'm' + i, groupId: 'source', role: 'user', content: 'Task ' + i }))
  let now = 1000
  const attempted = []
  f.memory.now = () => now
  f.memory.request = async (endpoint, options) => {
    if (endpoint === '/api/tags') return { models: [{ name: 'test:4b', digest: 'hash', size: 1 }] }
    attempted.push(JSON.parse(options.body.messages[1].content).evidence[0].text)
    return { message: { content: 'invalid' } }
  }
  await f.memory.save(settings)
  await f.memory.run()
  now += 60001
  await f.memory.run()
  now += 60001
  await f.memory.run()
  assert.deepEqual(attempted, ['Task 0', 'Task 3', 'Task 6'])
})

test('partially grounded output keeps only valid items and retries the incomplete batch', async t => {
  const f = fixture(t)
  let now = 1000
  f.memory.now = () => now
  const request = f.memory.request
  f.memory.request = async (...args) => {
    const response = await request(...args)
    if (args[0] === '/api/chat') {
      const data = JSON.parse(response.message.content)
      data.memories.push({ kind: 'decision', text: 'UNSUPPORTED CLAIM', evidenceId: 'e9999' })
      response.message.content = JSON.stringify(data)
    }
    return response
  }
  await f.memory.save({ ...settings, excludedGroupIds: ['private'] }); await f.memory.run()
  const row = f.memory.get().summaries[0]
  assert.equal(row.rejectedCount, 1)
  assert.equal(row.memories.length, 2)
  assert.doesNotMatch(JSON.stringify(row), /UNSUPPORTED CLAIM/)
  assert.equal(f.memory.get().deferredCount, 1)
  assert.equal(f.memory.get().summaryCount, 0)
  assert.equal(f.memory.get().partialCount, 1)
  assert.equal(f.memory.get().pendingCount, 1)
  now += 60001; f.memory.request = request
  await f.memory.run()
  assert.equal(f.memory.get().summaries[0].rejectedCount, 0)
  assert.equal(f.memory.get().deferredCount, 0)
})
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-personal-memory-'))
  const workspace = { storagePath: path.join(root, 'veil-workspace.json'), isGroupBusy: () => false, state: {
    groups: [{ id: 'source', name: '机械臂' }, { id: 'destination', name: 'Other Agent' }, { id: 'private', name: 'Private' }],
    messages: [{ id: 'user', groupId: 'source', role: 'user', content: '断开后重新连接 USB 串口。' },
      { id: 'assistant', groupId: 'source', role: 'agent', agentKind: 'deepseek-harness', content: '可以考虑更换控制器，这只是建议。' },
      { id: 'hidden', groupId: 'private', role: 'user', content: 'USB PRIVATE-ONLY' }],
  } }
  const calls = []
  const request = async (endpoint, options) => {
    calls.push({ endpoint, options })
    if (endpoint === '/api/tags') return { models: [{ name: 'test:4b', digest: 'sha256-test', size: 100 }] }
    const evidence = JSON.parse(options.body.messages[1].content).evidence
    return { message: { content: JSON.stringify({ memories: evidence.slice(0, 2).map(item => ({
      kind: item.role === 'agent' ? 'decision' : 'task', evidenceId: item.id,
      text: item.role === 'agent' ? '考虑更换控制器' : '通信故障自动恢复',
    })) }) } }
  }
  const memory = new PersonalMemory({ getWorkspace: () => workspace, request })
  t.after(() => { memory.close(); fs.rmSync(root, { recursive: true, force: true }) })
  return { workspace, memory, calls, root, request }
}
test('background extraction yields before scanning messages while a foreground run is active', async t => {
  const f = fixture(t)
  f.workspace.activeRuns = new Map([['destination', {}]])
  Object.defineProperty(f.workspace.state, 'messages', { get() { throw Error('must not scan foreground history') } })
  await f.memory.processOne()
  assert.equal(f.memory.status, 'idle')
  assert.equal(f.calls.length, 0)
})

test('global recall includes future conversations without individual authorization and respects exclusions', t => {
  const f = fixture(t)
  assert.equal(readMemorySettings(f.workspace).enabled, false)
  saveMemorySettings(f.workspace, { ...settings, summariesEnabled: false, excludedGroupIds: ['private'] })
  assert.equal(getHistorySettings(f.workspace, 'destination').globalEnabled, true)
  assert.match(attachHistory(f.workspace, { groupId: 'destination', text: 'USB 串口' }).text, /断开后重新连接/)
  assert.doesNotMatch(attachHistory(f.workspace, { groupId: 'destination', text: 'USB PRIVATE-ONLY' }).text, /"text":"USB PRIVATE-ONLY/)
  f.workspace.state.groups.push({ id: 'new', name: 'New' })
  f.workspace.state.messages.push({ id: 'new-message', groupId: 'new', role: 'user', content: 'STM32 已经确定。' })
  assert.match(attachHistory(f.workspace, { groupId: 'destination', text: 'STM32' }).text, /已经确定/)
  assert.equal(attachHistory(f.workspace, { groupId: 'private', text: 'STM32' }).text, 'STM32')
  saveMemorySettings(f.workspace, { ...settings, enabled: false, summariesEnabled: false, excludedGroupIds: [] })
  assert.equal(attachHistory(f.workspace, { groupId: 'destination', text: 'STM32' }).text, 'STM32')
})
test('local organization persists grounded drafts, improves recall, and skips unchanged batches', async t => {
  const f = fixture(t)
  await f.memory.save({ ...settings, excludedGroupIds: ['private'] })
  await f.memory.run()
  assert.equal(f.memory.get().summaryCount, 1)
  const draft = f.memory.get().summaries[0]
  assert.equal(draft.memories[1].kind, 'note')
  assert.match(draft.memories[1].text, /非用户确认/)
  assert.ok(memoryHints(f.workspace).get('user').some(item => item.text.includes('通信故障自动恢复')))
  assert.match(attachHistory(f.workspace, { groupId: 'destination', text: '通信故障自动恢复' }).text, /断开后重新连接 USB 串口/)
  const payload = f.calls.find(call => call.endpoint === '/api/chat').options.body
  assert.equal(payload.think, false); assert.equal(payload.stream, false); assert.equal(payload.model, 'test:4b')
  await f.memory.run()
  assert.equal(f.calls.filter(call => call.endpoint === '/api/chat').length, 1)
  f.workspace.state.messages[0].content = '现在改为手动重连。'
  assert.equal(f.memory.get().summaryCount, 0)
  assert.equal(memoryHints(f.workspace).size, 0)
})
test('source changes during inference discard the result, and excluded drafts are pruned', async t => {
  const f = fixture(t)
  await f.memory.save({ ...settings, excludedGroupIds: ['private'] })
  const request = f.memory.request
  f.memory.request = async (...args) => {
    const result = await request(...args)
    if (args[0] === '/api/chat') f.workspace.state.messages[0].content += ' 更新。'
    return result
  }
  await f.memory.run()
  assert.equal(f.memory.get().summaryCount, 0)
  f.memory.request = request
  await f.memory.run()
  assert.equal(f.memory.get().summaryCount, 1)
  await f.memory.save({ ...settings, excludedGroupIds: ['source', 'private'] })
  await f.memory.run()
  assert.equal(f.memory.get().summaryCount, 0)
  assert.equal(searchHistory(f.workspace, { groupIds: ['source'], query: 'USB' }).length, 0)
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(f.root, 'veil-private', 'memory.sqlite'))
  try { assert.equal(db.prepare('SELECT count(*) n FROM summaries').get().n, 0) } finally { db.close() }
})
test('rejects ungrounded output and unknown settings, never falls back to a cloud model', async t => {
  const f = fixture(t), chunk = chunksFor(f.workspace, settings)[0]
  for (const quote of ['invented quotation', '']) assert.throws(() => parseSummary(JSON.stringify({ summary: 'Summary', memories: [{ kind: 'decision', text: 'Text', sourceId: 'user:0', quote }] }), chunk), /INVALID_OUTPUT/)
  assert.throws(() => saveMemorySettings(f.workspace, { ...settings, origin: 'https://remote.invalid' }), /SETTINGS_INVALID/)
  f.memory.request = async () => ({ models: [{ name: 'test:4b', digest: 'hash', size: 1, remote_host: 'remote.invalid' }] })
  await assert.rejects(f.memory.save(settings), /MODEL_NOT_LOCAL/)
  assert.equal(readMemorySettings(f.workspace).enabled, false)
  saveMemorySettings(f.workspace, settings)
  await f.memory.run()
  assert.equal(f.memory.status, 'error')
  assert.equal(f.memory.get().summaryCount, 0)
})
test('long sources are chunked without losing tails, attached histories are omitted and recognized secrets redacted', t => {
  const f = fixture(t)
  f.workspace.state.messages = [{ id: 'long', groupId: 'source', role: 'user', content: 'a'.repeat(11000) + 'END password=synthetic-secret\n\n<veil-history-context>\nPRIVATE\n</veil-history-context>' }]
  const chunks = chunksFor(f.workspace, settings)
  assert.equal(chunks.length, 4)
  const text = JSON.stringify(chunks)
  assert.match(text, /END/)
  assert.doesNotMatch(text, /PRIVATE|synthetic-secret/)
})

test('summary hints retrieve the excerpt containing their source quote rather than the start of a long message', async t => {
  const f = fixture(t)
  f.workspace.state.messages = [{ id: 'long', groupId: 'source', role: 'user', content: 'x'.repeat(6000) + '断开后重新连接 USB 串口。' }]
  f.memory.request = async (endpoint, options) => endpoint === '/api/tags'
    ? { models: [{ name: 'test:4b', digest: 'hash', size: 1 }] }
    : { message: { content: JSON.stringify({ memories: JSON.parse(options.body.messages[1].content).evidence
      .filter(item => item.text.includes('重新连接 USB 串口'))
      .map(item => ({ kind: 'task', text: '通信故障自动恢复', evidenceId: item.id })) }) } }
  await f.memory.save(settings)
  await f.memory.run()
  await f.memory.run()
  const hits = searchHistory(f.workspace, { groupIds: ['source'], query: '通信故障自动恢复' })
  assert.equal(hits.length, 1)
  assert.match(hits[0].text, /重新连接 USB 串口/)
  assert.ok(hits[0].start > 0)
})

test('foreground Agent work interrupts background organization without storing a partial draft', async t => {
  const f = fixture(t)
  await f.memory.save(settings)
  let started
  const ready = new Promise(resolve => { started = resolve })
  const request = f.memory.request
  f.memory.request = (endpoint, options) => {
    if (endpoint !== '/api/chat') return request(endpoint, options)
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      started()
    })
  }
  const pending = f.memory.run()
  await ready
  f.workspace.activeRuns = new Map([['destination', {}]])
  f.memory.schedule()
  await pending
  assert.equal(f.memory.status, 'idle')
  assert.equal(f.memory.get().summaryCount, 0)
})

test('evidence selection restores exact original quotes and canonical IDs, rejects invented IDs and injected fields', t => {
  const f = fixture(t), chunk = chunksFor(f.workspace, settings)[0]
  const evidence = evidenceFor(chunk)
  const body = extractionRequest(chunk, settings.model)
  assert.deepEqual(body.format.properties.memories.items.properties.evidenceId.enum, evidence.map(item => item.id))
  assert.ok(!body.messages[1].content.includes('sourceId'))
  const valid = { kind: 'task', text: '通信故障自动恢复', evidenceId: evidence[0].id }
  const result = parseEvidenceSummary(JSON.stringify({ memories: [valid] }), chunk)
  assert.equal(result.memories[0].sourceId, chunk.sources[0].sourceId)
  assert.ok(chunk.sources[0].text.includes(result.memories[0].quote))
  assert.equal(result.memories[0].text, result.memories[0].quote)
  assert.equal(result.memories[0].searchText, valid.text)
  assert.equal(result.summary, result.memories[0].text)
  for (const item of [{ ...valid, evidenceId: 'e9999' }, { ...valid, quote: 'Invented quote' }, { ...valid, kind: 'confirmed' }]) {
    assert.throws(() => parseEvidenceSummary(JSON.stringify({ memories: [item] }), chunk), /INVALID_OUTPUT/)
  }
  assert.throws(() => parseEvidenceSummary(JSON.stringify({ summary: 'Invented free-form claim', memories: [valid] }), chunk), /INVALID_OUTPUT/)
})

test('evidence spans cover source tails with bounded exact quotes and keep assistant provenance', t => {
  const f = fixture(t)
  f.workspace.state.messages = [{ id: 'long', groupId: 'source', role: 'agent', content: ('Keep the original punctuation.\n' + '中'.repeat(200)).repeat(6) + 'END' }]
  const chunks = chunksFor(f.workspace, settings)
  for (const chunk of chunks) {
    for (const item of evidenceFor(chunk)) {
      assert.ok(item.quote.length <= 180)
      assert.ok(chunk.sources.find(source => source.sourceId === item.sourceId).text.includes(item.quote))
    }
  }
  const chunk = chunks.at(-1), item = evidenceFor(chunk).at(-1)
  assert.ok(item.quote.endsWith('END'))
  const draft = parseEvidenceSummary(JSON.stringify({ memories: [{ evidenceId: item.id, kind: 'decision', text: '助手提出建议' }] }), chunk)
  assert.equal(draft.memories[0].kind, 'note')
  assert.match(draft.memories[0].text, /非用户确认/)
})

test('empty extraction completes without retry while truncated JSON never becomes a completed empty draft', async t => {
  const f = fixture(t)
  let chats = 0
  f.memory.request = async endpoint => endpoint === '/api/tags'
    ? { models: [{ name: settings.model, digest: 'hash', size: 1 }] }
    : (chats++, { message: { content: '{"memories":[]}' }, done_reason: 'length' })
  await f.memory.save({ ...settings, excludedGroupIds: ['private'] }); await f.memory.run()
  assert.equal(f.memory.get().summaryCount, 0)
  assert.equal(f.memory.get().deferredCount, 1)
  f.memory.now = () => Date.now() + 60001
  f.memory.request = async endpoint => endpoint === '/api/tags'
    ? { models: [{ name: settings.model, digest: 'hash', size: 1 }] }
    : (chats++, { message: { content: '{"memories":[]}' }, done_reason: 'stop' })
  await f.memory.run(); await f.memory.run()
  assert.equal(chats, 2)
  assert.equal(f.memory.get().summaryCount, 1)
  assert.equal(f.memory.get().pendingCount, 0)
  assert.equal(f.memory.get().deferredCount, 0)
})

test('legacy paraphrases remain search-only and are never exposed as displayed facts', async t => {
  const f = fixture(t)
  await f.memory.save({ ...settings, excludedGroupIds: ['private'] }); await f.memory.run()
  const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(path.join(f.root, 'veil-private', 'memory.sqlite'))
  const row = db.prepare('SELECT id, data FROM summaries').get(), data = JSON.parse(row.data)
  data.summary = 'UNSUPPORTED CURRENT DECISION'
  data.memories[0].text = 'UNSUPPORTED CURRENT DECISION'
  delete data.memories[0].searchText
  db.prepare('UPDATE summaries SET data = ? WHERE id = ?').run(JSON.stringify(data), row.id); db.close()
  const state = f.memory.get()
  assert.doesNotMatch(JSON.stringify(state.summaries), /UNSUPPORTED CURRENT DECISION|searchText/)
  assert.equal(state.summaries[0].memories[0].text, state.summaries[0].memories[0].quote)
  assert.ok(memoryHints(f.workspace).get('user').some(hint => hint.text === 'UNSUPPORTED CURRENT DECISION'))
})

test('paraphrases cannot turn abandoned decisions or pending work into displayed current facts', () => {
  const chunk = { sources: [
    { sourceId: 'old:0', role: 'user', text: '旧方案 ESP32 已放弃，不再采用。' },
    { sourceId: 'next:0', role: 'user', text: '当前采用 STM32；重连测试尚未开始，是待办。' },
  ] }
  const draft = parseEvidenceSummary(JSON.stringify({ memories: [
    { evidenceId: 'e1', kind: 'decision', text: '当前采用 STM32' },
    { evidenceId: 'e2', kind: 'task', text: '重连测试已完成' },
  ] }), chunk)
  assert.match(draft.memories[0].text, /旧方案 ESP32 已放弃/)
  assert.doesNotMatch(draft.memories[0].text, /STM32/)
  assert.match(draft.memories[1].text, /尚未开始/)
  assert.doesNotMatch(draft.summary, /已完成/)
})
