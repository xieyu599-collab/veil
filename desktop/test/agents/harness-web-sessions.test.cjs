const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { HarnessWebSessions, harnessModels } = require('../../src/agents/harness-web-sessions.cjs')
const { outboundWirePayloadBytes } = require('../../src/collaboration/outbound-payload.cjs')
const sessionId = 'a5076fe4-f75b-402b-a39c-d1e43a5ad47f'
const modelCatalog = { default: { provider: 'official', model: 'flash', reasoningEffort: 'high' }, groups: [
  { id: 'official', name: 'Official', models: [{ id: 'flash', name: 'Flash', reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' } }] },
  { id: 'relay', name: 'Relay', models: [{ id: 'gpt', name: 'GPT', reasoning: { efforts: [{ id: 'high' }] } }] },
] }

test('Harness catalogs retain exact routes and source labels while excluding private metadata', () => {
  const value = harnessModels({ ...modelCatalog, token: 'private-token', groups: [...modelCatalog.groups, null, { id: 'bad', models: [null] }] })
  assert.deepEqual(value.models.map(row => row.name), ['Official · Flash', 'Relay · GPT'])
  assert.deepEqual(value.routes.get('relay/gpt'), { provider: 'relay', model: 'gpt' })
  assert.deepEqual(value.models[0].efforts, ['off', 'high'])
  assert.doesNotMatch(JSON.stringify(value.models), /private-token|token/)
})

test('linked model reads reflect native selection, coalesce catalogs and never create or prompt a session', async t => {
  const f = fixture(t); await f.link(); f.calls.length = 0
  const rpc = f.service.rpc; let current = { provider: 'relay', model: 'gpt', reasoningEffort: 'high' }
  f.service.rpc = async (method, ...args) => {
    if (method === 'modelCatalog') { f.calls.push(method); return modelCatalog }
    const result = await rpc(method, ...args)
    if (method === 'projections') result.values.modelSelection = { next: current }
    return result
  }
  const [first] = await Promise.all([f.service.models('linked'), f.service.models('linked')])
  assert.equal(first.nativeModel, 'relay/gpt'); assert.equal(first.nativeEffort, 'high')
  assert.equal(f.calls.filter(m => m === 'modelCatalog').length, 1)
  current = { provider: 'official', model: 'flash', reasoningEffort: 'off' }
  assert.equal((await f.service.models('linked')).nativeModel, 'official/flash')
  await f.service.models('linked', true)
  assert.equal(f.calls.filter(m => m === 'modelCatalog').length, 2)
  assert.equal(f.calls.every(m => ['modelCatalog', 'projections'].includes(m)), true)
})

test('native model switches are verified before prompting and preserve session identity and history', async t => {
  const f = fixture(t); await f.link(); f.prepare()
  const rpc = f.service.rpc, before = f.events.slice(); const requests = []
  let selected = { provider: 'official', model: 'flash', reasoningEffort: 'high' }
  f.service.rpc = async (method, request, options) => {
    requests.push({ method, request })
    if (method === 'modelCatalog') return modelCatalog
    if (method === 'selectModel') { const { sessionId: id, ...selection } = request; assert.equal(id, sessionId); selected = selection; return { selected } }
    const result = await rpc(method, request, options)
    if (method === 'projections') result.values.modelSelection = { next: selected }
    return result
  }
  const result = await f.service.run({}, '', f.root, { modelGroupId: 'linked', model: 'relay/gpt', reasoningEffort: 'high' })
  assert.equal(result.text, 'Shared reply')
  assert.equal(result.sessionRef, sessionId)
  assert.deepEqual(f.events.slice(0, before.length), before)
  assert.ok(requests.findIndex(r => r.method === 'selectModel') < requests.findIndex(r => r.method === 'prompt'))
  assert.equal(requests.find(r => r.method === 'prompt').request.sessionId, sessionId)
  requests.length = 0
  await f.service.run({}, '', f.root, { modelGroupId: 'linked', model: 'relay/gpt', reasoningEffort: 'high' })
  assert.equal(requests.some(r => r.method === 'selectModel'), false)
})

test('failed, mismatched or unsupported model selection never dispatches or silently falls back', async t => {
  for (const mode of ['rejected', 'wrong-receipt', 'wrong-projection', 'wrong-effort', 'unknown-model', 'unsupported-effort']) {
    const f = fixture(t); await f.link(); f.prepare(); const rpc = f.service.rpc
    let selected = { provider: 'official', model: 'flash', reasoningEffort: 'high' }
    f.service.rpc = async (method, request, options) => {
      if (method === 'modelCatalog') return modelCatalog
      if (method === 'selectModel') {
        if (mode === 'rejected') throw new Error('private provider detail')
        const next = { provider: 'relay', model: 'gpt', reasoningEffort: mode === 'wrong-effort' ? 'off' : 'high' }
        if (mode !== 'wrong-projection') selected = next
        return { selected: mode === 'wrong-receipt' ? { provider: 'official', model: 'flash' } : next }
      }
      const result = await rpc(method, request, options)
      if (method === 'projections') result.values.modelSelection = { next: selected }
      return result
    }
    await assert.rejects(f.service.run({}, '', f.root, { modelGroupId: 'linked', model: mode === 'unknown-model' ? 'unknown/model' : 'relay/gpt',
      reasoningEffort: mode === 'unsupported-effort' ? 'off' : 'high' }), /LOCAL_MODEL_UNAVAILABLE/)
    assert.equal(f.calls.includes('prompt'), false)
    assert.equal(f.service.links.linked.pending, undefined)
    assert.equal(f.service.running.size, 0)
  }
})

test('report copying reads only the selected completed turn, retains public text verbatim and stops paging at its start', async () => {
  const service = new HarnessWebSessions({ storagePath: path.join(os.tmpdir(), 'missing-harness-copy-links.json') })
  const text = '# Report\r\n\tcode\r\n| A | B |\r\n'
  const row = (seq, type, turn, extra = {}) => ({ event: { seq, type, surfaceOp: 'append', data: { turn, ...extra } } })
  const pages = [
    { records: [row(20, 'assistant/message', 3, { step: 2, message: { content: [{ type: 'reasoning', text: 'private thought' }, { type: 'text', text: text.slice(0, 8) }, { type: 'text', text: text.slice(8) }] } }), row(21, 'turn/end', 3), row(22, 'user/message', 4)], hasMore: true },
    { records: [row(10, 'turn/start', 3), row(11, 'assistant/message', 3, { step: 1, message: { content: 'obsolete retry' } }),
      row(12, 'assistant/message', 3, { step: 1, message: { content: 'Public progress' } }), row(13, 'tool/result', 3, { message: { content: 'private tool output' } })], hasMore: true },
  ]
  const calls = []
  service.rpc = async (method, request) => { calls.push({ method, request }); return method === 'projections' ? { kind: 'sequenced', asOfSeq: 30 } : pages.shift() }
  assert.deepEqual(await service.readCopyableTurn({ sessionId, turn: 3 }), ['Public progress', text])
  assert.equal(pages.length, 0)
  assert.deepEqual(calls.map(row => row.method), ['projections', 'page', 'page'])
  assert.equal(calls[1].request.throughSeq, 30)
  assert.equal(calls[2].request.beforeSeq, 20)
  assert.equal(calls.every(row => (row.request.sessionId || row.request.address?.sessionId) === sessionId), true)
})

test('report copying refuses invalid identities, unfinished, edited, missing and non-progressing history', async () => {
  const service = new HarnessWebSessions({ storagePath: path.join(os.tmpdir(), 'missing-harness-copy-links.json') })
  const target = { sessionId, turn: 3 }
  const row = (type, turn = 3, extra = {}) => ({ event: { seq: 1, type, data: { turn }, ...extra } })
  let calls = 0, page
  service.rpc = async method => { calls++; return method === 'projections' ? { kind: 'sequenced', asOfSeq: 30 } : page }
  for (const invalid of [{ ...target, sessionId: '../file' }, { ...target, turn: '3' }, { ...target, turn: -1 }, null]) {
    await assert.rejects(service.readCopyableTurn(invalid), /LOCAL_HARNESS_INVALID/)
  }
  assert.equal(calls, 0)
  for (const records of [
    [row('turn/start')],
    [row('turn/start'), row('turn/end'), row('assistant/message', 3, { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } })],
    [row('turn/start'), row('turn/end'), row('user/message', 4, { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } })],
    [],
  ]) {
    page = { records, hasMore: false }
    await assert.rejects(service.readCopyableTurn(target), /LOCAL_HARNESS_(BUSY|UNAVAILABLE|LIMIT)/)
  }
  page = { records: [row('tool/result')], hasMore: true }
  await assert.rejects(service.readCopyableTurn(target), /LOCAL_HARNESS_LIMIT/)
})

test('removal is a durable local preference and restoration preserves native and linked history', async t => {
  const f=fixture(t); await f.link()
  const before=JSON.stringify(f.workspace.state)
  f.calls.length=0
  await f.service.setRemoved('local-harness',sessionId,true)
  assert.equal((await f.service.list())[0].removed,true)
  assert.equal(JSON.stringify(f.workspace.state),before)
  const restored=new HarnessWebSessions({storagePath:f.service.storagePath,getWorkspace:()=>f.workspace})
  assert.equal(restored.removedSessions.has(sessionId),true)
  assert.equal(restored.links.linked.sessionId,sessionId)
  await f.service.setRemoved('local-harness',sessionId,false)
  assert.equal((await f.service.list())[0].removed,false)
  assert.deepEqual([...f.service.removedSessions],[])
  assert.equal(f.calls.every(method=>method==='list'),true)
})

test('removal validates identities and refuses running sessions', async t => {
  const f=fixture(t)
  await assert.rejects(f.service.setRemoved('wrong',sessionId,true),/LOCAL_HARNESS_INVALID/)
  await assert.rejects(f.service.setRemoved('local-harness','../file',true),/LOCAL_HARNESS_INVALID/)
  await assert.rejects(f.service.setRemoved('local-harness',sessionId,'true'),/LOCAL_HARNESS_INVALID/)
  const rpc=f.service.rpc
  f.service.rpc=async(method,...args)=>{const result=await rpc(method,...args);if(method==='list')result.items[0].running=true;return result}
  await assert.rejects(f.service.setRemoved('local-harness',sessionId,true),/LOCAL_HARNESS_BUSY/)
  assert.equal(f.service.removedSessions.size,0)
})

test('native prefixed session IDs link, import history and survive restart', async t => {
  const f = fixture(t), nativeId = `session-${sessionId}`
  const rpc = f.service.rpc
  f.service.rpc = async (method, request, options) => {
    const result = await rpc(method, request, options)
    return method === 'list' ? { items: result.items.map(row => ({ ...row, sessionId: nativeId })) } : result
  }
  const { groupId } = await f.service.link('local-harness', nativeId)
  assert.equal(f.workspace.state.groups[0].harnessSessionId, nativeId)
  assert.equal(f.workspace.state.messages.some(row => row.content === 'Previous question'), true)
  const { normalizeLoadedGroup } = require('../../src/workspace/local-workspace-message-records.cjs')
  assert.equal(normalizeLoadedGroup(f.workspace.state.groups[0]).harnessSessionId, nativeId)
  const restored = new HarnessWebSessions({ storagePath: f.service.storagePath, getWorkspace: () => f.workspace })
  assert.equal(restored.links[groupId].sessionId, nativeId)
  await assert.rejects(f.service.link('local-harness', `session-${nativeId}`), /LOCAL_HARNESS_INVALID/)
})

test('workspace registry supplies native membership, ordering and archive status', async t => {
  const f = fixture(t)
  const nativeId = `session-${sessionId}`, archivedId = 'session-00000000-0000-0000-0000-000000000002'
  f.service.rpc = async () => ({ items: [
    { sessionId, cwd: f.root, projections: { values: { title: 'Standalone' } } },
    { sessionId: archivedId, cwd: f.root, projections: { values: { title: 'Archived' } } },
    { sessionId: nativeId, cwd: f.root, projections: { values: { title: 'Native chat' } } },
  ] })
  f.service.readWorkspaceIndex = () => ({ global: { workspaceIds: ['w2', 'w1'], archivedSessionIds: [archivedId] },
    tables: { workspaces: { w1: { title: 'Veil', path: f.root, sessionIds: [nativeId, archivedId] }, w2: { title: 'Other', path: f.root, sessionIds: [] } } } })
  const rows = await f.service.list()
  assert.equal(rows[0].nativeWorkspace, false)
  assert.equal(rows[1].archived, true); assert.equal(rows[1].nativeWorkspace, false)
  assert.equal(rows[2].workspaceName, 'Veil'); assert.equal(rows[2].nativeWorkspace, true)
  assert.equal(rows[2].workspaceOrder, 1); assert.equal(rows[2].sessionOrder, 0)
})

test('resolves missing list titles, falls back to human messages and caches by update time', async t => {
  const f = fixture(t)
  const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`)
  let updatedAt = 1, calls = 0, active = 0, peak = 0
  f.service.rpc = async (method, request) => {
    if (method === 'list') return { items: ids.map((sessionId, i) => ({ sessionId, cwd: f.root, updatedAt,
      ...(i === 0 ? { projections: { values: { title: 'Existing title' } } } : {}) })) }
    active++; peak = Math.max(peak, active); calls++
    try {
      await new Promise(resolve => setImmediate(resolve))
      const i = ids.indexOf(request.sessionId || request.address?.sessionId)
      if (method === 'projections') {
        if (i === 5) throw new Error('LOCAL_HARNESS_UNAVAILABLE')
        return { kind: 'sequenced', asOfSeq: 9999, values: { title: i === 1 ? `Native title ${updatedAt}` : i === 3 ? 'Earlier conversation in this chat' : null } }
      }
      assert.equal(request.throughSeq, 128)
      if (i === 4) return { records: [] }
      return { records: [
        { event: { type: 'user/message', seq: 0, data: { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Hidden timestamp' }] } } },
        { event: { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'Assistant text' }] } } } },
        { event: { type: 'user/message', seq: 2, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: i === 2 ? 'Actual\n user question' : 'Earlier conversation in this chat (reference only):\nOld text\n\nCurrent request:\nPackage the project\n\nVeil conversation notes:\nPrivate context' }] } } },
      ] }
    } finally { active-- }
  }
  const rows = await f.service.list()
  assert.deepEqual(rows.map(row => row.name), ['Existing title', 'Native title 1', 'Actual user question', 'Package the project', '', ''])
  assert.ok(peak <= 4)
  const firstCalls = calls
  await Promise.all([f.service.list(), f.service.list()]); assert.equal(calls, firstCalls)
  updatedAt++
  assert.equal((await f.service.list())[1].name, 'Native title 2')
  assert.ok(calls > firstCalls)
  const before = calls
  await f.service.list({ includeTitles: false }); assert.equal(calls, before)
})

test('repairs a linked UUID placeholder while preserving a user-renamed title', async t => {
  const f = fixture(t); await f.link()
  f.workspace.state.groups[0].name = sessionId
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.groups[0].name, 'Shared chat')
  f.workspace.state.groups[0].name = 'My custom title'
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.groups[0].name, 'My custom title')
})

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-web-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = {
    state: { groups: [], messages: [] }, isGroupBusy: () => false,
    createGroup(input, initialize) {
      const previous = { groups: [...this.state.groups], messages: [...this.state.messages] }
      const group = { ...input, id: 'linked', agentKinds:['deepseek-harness'] }
      this.state.groups.push(group)
      try { initialize?.(group, this.state); return group }
      catch (error) { Object.assign(this.state, previous); throw error }
    },
    deleteGroup(id) { this.state.groups = this.state.groups.filter(row => row.id !== id) },
  }
  workspace.conversations = { commit: fn => fn(workspace.state) }
  const service = new HarnessWebSessions({ storagePath: path.join(root, 'links.json'), getWorkspace: () => workspace })
  const events = [
    { seq:0,type:'user/message',time:1,surfaceOp:'append',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'Previous question'}]} },
    { seq:1,type:'assistant/message',time:2,surfaceOp:'append',data:{turn:1,message:{content:[{type:'reasoning',text:'Private'}, {type:'text',text:'Previous answer'}]}} },
  ]
  let loseReceipt = false, failReads = 0, nativeMode = 'danger-full-access'
  const calls = []
  service.rpc = async (method, request, options = {}) => {
    calls.push(method)
    if (method === 'list') return { items:[{sessionId,cwd:root,updatedAt:2,projections:{values:{title:'Shared chat'}}}] }
    if (method === 'projections') {
      if (failReads > 0) { failReads--; throw new Error('LOCAL_HARNESS_UNAVAILABLE') }
      return { kind:'sequenced', asOfSeq:events.at(-1).seq, values:{permissions:{currentValue:nativeMode}} }
    }
    if (method === 'permissions') { nativeMode=request.mode; return {result:{kind:'success'}} }
    if (method === 'page') return { records:events.map(event=>({type:'event',event})),hasMore:false }
    if (method === 'cancel') return {}
    if (method === 'prompt') {
      const message = {type:'client-request',rpcId:'rpc',method:'session/prompt',payload:{args:{request}}}
      await options.beforeSend?.(message); options.onDispatch?.()
      const seq = events.length
      events.push(
        {seq,type:'turn/start',data:{turn:2}},
        {seq:seq+1,type:'user/message',time:3,surfaceOp:'append',data:{role:'user',source:{kind:'user',rpcId:request.requestId},content:request.content}},
        {seq:seq+2,type:'assistant/message',time:4,surfaceOp:'append',data:{turn:2,message:{content:[{type:'text',text:'Shared reply'}]}}},
        {seq:seq+3,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
      )
      if (loseReceipt) throw new Error('LOCAL_HARNESS_UNAVAILABLE')
      return {accepted:true}
    }
    throw new Error('Unexpected method')
  }
  const link = () => service.link('local-harness', sessionId)
  const prepare = () => {
    workspace.state.groups[0].allowWrite = true
    workspace.state.messages.push({id:'local-user',groupId:'linked',role:'user',content:'Current request'})
  }
  return {root,service,workspace,events,calls,link,prepare,loseReceipt:()=>{loseReceipt=true},failRead:()=>{failReads=1}}
}

function nativeWorkspace(f) {
  f.service.readWorkspaceIndex = () => ({ global: { workspaceIds: ['native'] },
    tables: { workspaces: { native: { path: f.root, sessionIds: [sessionId] } } } })
  f.service.releaseSession = () => { throw new Error('Mirroring must not release the native owner') }
  f.workspace.storagePath = path.join(f.root, 'workspace.json')
}

test('first unified send prepares one native session and persists its identity without prompting or changing permissions', async t => {
  const f = fixture(t)
  f.workspace.createGroup({ conversationType: 'direct', directAgentKind: 'deepseek-harness', workdir: f.root, allowWrite: false })
  const rpc = f.service.rpc
  let creations = 0
  f.service.rpc = async (method, request, options) => {
    if (method === 'create') { creations++; assert.equal(request.cwd, f.root); return { sessionId } }
    return rpc(method, request, options)
  }
  await Promise.all([f.service.ensureGroupSession('linked'), f.service.ensureGroupSession('linked')])
  assert.equal(creations, 1)
  assert.equal(f.workspace.state.groups[0].harnessSessionId, sessionId)
  assert.equal(f.workspace.state.groups[0].allowWrite, false)
  assert.equal(f.calls.some(method => ['prompt', 'permissions', 'selectModel'].includes(method)), false)
  const restored = new HarnessWebSessions({ storagePath: f.service.storagePath, getWorkspace: () => f.workspace })
  restored.rpc = () => { throw Error('must reuse existing link') }
  assert.equal(await restored.ensureGroupSession('linked'), sessionId)
})

test('main dispatch prefers native sessions, preserves CLI-only installations, and never falls back after a native failure', async () => {
  const vm = require('node:vm'), main = fs.readFileSync(path.join(__dirname, '../../src/main.cjs'), 'utf8')
  const code = main.slice(main.indexOf('async function runCoreAgent('), main.indexOf('\nfunction localAttachmentSupport('))
  const calls = [], context = { sharedSshServers: null, workspace: { state: { groups: [{ id: 'g', conversationType: 'direct', directAgentKind: 'deepseek-harness' }] } },
    agentModels: null, harnessNativeLauncher: { ensure: async () => { calls.push('ensure') } },
    harnessSessions: { linked: () => false, ensureGroupSession: async () => { calls.push('session') }, run: async () => { calls.push('native'); return { text: 'native' } } },
    nativeShellEnvironment: async () => ({ env: {}, home: '' }), nativeCredentialEnvironment: () => ({}), networkEnvironment: () => ({}),
    runAgent: async () => { calls.push('cli'); return { text: 'cli' } },
  }
  const run = vm.runInNewContext(code + '\nrunCoreAgent', context), agent = { kind: 'deepseek-harness', executable: 'native-cli' }
  assert.equal((await run(agent, 'task', '/project', { modelGroupId: 'g' })).text, 'native')
  assert.deepEqual(calls, ['ensure', 'session', 'native'])
  calls.length = 0
  context.harnessNativeLauncher.ensure = async () => { throw Error('HARNESS_START_MISSING') }
  assert.equal((await run(agent, 'task', '/project', { modelGroupId: 'g' })).text, 'cli')
  assert.deepEqual(calls, ['cli'])
  calls.length = 0
  context.harnessSessions.linked = () => true
  await assert.rejects(run(agent, 'task', '/project', { modelGroupId: 'g' }), /HARNESS_START_MISSING/)
  assert.deepEqual(calls, [])
  context.harnessSessions.linked = () => false
  context.harnessNativeLauncher.ensure = async () => { throw Error('HARNESS_START_TIMEOUT') }
  await assert.rejects(run(agent, 'task', '/project', { modelGroupId: 'g' }), /HARNESS_START_TIMEOUT/)
  assert.deepEqual(calls, [])
  assert.equal((await run(agent, 'metadata', '/project', { modelGroupId: 'g', metadataOnly: true })).text, 'cli')
})

test('native session preparation rejects invalid identities and changed workspaces before dispatch', async t => {
  for (const badId of ['', {}, [sessionId], 'invalid']) {
    const f = fixture(t)
    f.workspace.createGroup({ conversationType: 'direct', directAgentKind: 'deepseek-harness', workdir: f.root })
    f.service.rpc = async () => ({ sessionId: badId })
    await assert.rejects(f.service.ensureGroupSession('linked'), /LOCAL_HARNESS_INVALID/)
    assert.deepEqual(f.service.links, {})
    assert.equal(f.service.preparingGroups.size, 0)
  }
  const f = fixture(t)
  const group = f.workspace.createGroup({ conversationType: 'direct', directAgentKind: 'deepseek-harness', workdir: f.root })
  f.service.rpc = async () => { group.workdir = path.join(f.root, 'changed'); return { sessionId } }
  await assert.rejects(f.service.ensureGroupSession('linked'), /LOCAL_HARNESS_INVALID/)
  assert.equal(group.harnessSessionId, undefined)
  assert.deepEqual(f.service.links, {})
  const controller = new AbortController(); controller.abort()
  await assert.rejects(f.service.ensureGroupSession('linked', { signal: controller.signal }), /LOCAL_AGENT_EXECUTION_STOPPED/)
})

test('explicitly linked ungrouped native conversations remain eligible for background memory collection', async t => {
  const f = fixture(t)
  f.service.readWorkspaceIndex = () => ({ global: { workspaceIds: [] }, tables: { workspaces: {} } })
  await f.link()
  f.service.releaseSession = () => { throw Error('background must not release native owner') }
  f.events.push({ seq: 2, type: 'assistant/message', time: 3, surfaceOp: 'append',
    data: { message: { content: [{ type: 'text', text: 'New unified-session history' }] } } })
  const result = await f.service.syncNativeHistory()
  assert.equal(result.eligible, 1)
  assert.equal(result.mirrored, 1)
  assert.ok(f.workspace.state.messages.some(message => message.content === 'New unified-session history'))
})

test('unified Harness dispatch receives shared evidence on first send and contextual continuation without MCP', async t => {
  const f = fixture(t), { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
  const { saveMemorySettings } = require('../../src/workspace/personal-memory.cjs')
  const dispatched = [], rpc = f.service.rpc
  f.service.rpc = async (method, request, options) => {
    if (method === 'create') return { sessionId }
    if (method === 'prompt') dispatched.push(request.content[0].text)
    return rpc(method, request, options)
  }
  const workspace = new LocalWorkspace({ storagePath: path.join(f.root, 'unified.json'),
    detectAgents: async () => ['codex', 'deepseek-harness'].map(kind => ({ kind, name: kind, executable: 'synthetic', version: '1' })),
    credentialState: async () => ({ state: 'ready', source: 'native-credential' }), naturalAgentResponses: false, defaultYolo: false,
    runAgent: async (agent, prompt, workdir, options) => {
      await f.service.ensureGroupSession(options.modelGroupId, { signal: options.signal })
      return f.service.run(agent, prompt, workdir, options)
    } })
  f.service.workspace = () => workspace
  await workspace.refreshAgents()
  const source = workspace.createGroup({ name: '星砂项目', conversationType: 'direct', directAgentKind: 'codex', workdir: f.root })
  const target = workspace.createGroup({ name: 'Harness', conversationType: 'direct', directAgentKind: 'deepseek-harness', workdir: f.root })
  const message = workspace.addMessage(source.id, 'user', '星砂项目的校验标签确定为 SAND-32。')
  saveMemorySettings(workspace, { enabled: true, summariesEnabled: false, model: '', excludedGroupIds: [] })
  await workspace.sendMessage({ groupId: target.id, text: '星砂项目的校验标签是什么？', targetKinds: ['deepseek-harness'], mode: 'manual' })
  assert.equal(dispatched.length, 1)
  assert.match(dispatched[0], /<veil-history-context>/)
  assert.ok(dispatched[0].includes(message.id))
  assert.match(dispatched[0], /SAND-32/)
  workspace.conversations.commit(() => { message.content = '星砂项目的校验标签现在改为 SAND-47。' })
  await workspace.sendMessage({ groupId: target.id, text: '接着做', targetKinds: ['deepseek-harness'], mode: 'manual' })
  assert.equal(dispatched.length, 2)
  assert.ok(dispatched[1].startsWith('接着做'))
  assert.match(dispatched[1], /SAND-47/)
  assert.doesNotMatch(dispatched[1], /SAND-32/)
})

test('native workspace mirroring makes text searchable and exportable without prompting or releasing ownership', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const { searchHistory, attachHistory } = require('../../src/workspace/history-memory.cjs')
  const { workspaceToRecords } = require('../../src/workspace/memory-records.cjs')
  const { saveHistorySettings } = require('../../src/workspace/history-settings.cjs')
  const first = f.service.syncNativeHistory()
  assert.equal(f.service.syncNativeHistory(), first, 'overlapping ticks share one pass')
  await first
  assert.equal(f.workspace.state.groups.length, 1)
  assert.equal(f.workspace.state.groups[0].allowWrite, false)
  assert.equal(searchHistory(f.workspace, { groupIds: ['linked'], query: 'Previous' }).length, 2)
  const records = workspaceToRecords(f.workspace.state, { instanceId: 'test', groupIds: ['linked'] })
  assert.equal(records.length, 2)
  assert.equal(records[1].agent, 'deepseek-harness')
  assert.doesNotMatch(JSON.stringify(records), /Private/)
  f.workspace.state.groups.push({ id: 'codex', name: 'Codex', conversationType: 'direct', directAgentKind: 'codex' })
  saveHistorySettings(f.workspace, { groupId: 'codex', enabled: true, groupIds: ['linked'] })
  assert.match(attachHistory(f.workspace, { groupId: 'codex', text: 'Previous answer' }).text, /"role":"agent"/)
  f.events[1].data.message.content = [{ type: 'text', text: 'Updated STM32 answer' }]
  f.events.push({ seq: 2, type: 'turn/end', data: { turn: 1 } })
  await f.service.syncNativeHistory()
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 2)
  assert.equal(f.workspace.state.messages.length, 2)
  assert.equal(searchHistory(f.workspace, { groupIds: ['linked'], query: 'STM32' }).length, 1)
  assert.equal(f.calls.some(method => ['prompt', 'permissions', 'selectModel', 'cancel'].includes(method)), false)
  f.workspace.deleteGroup('linked')
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1, 'deleting the local mirror prevents automatic reimport')
})

test('background pass counts missing local mirrors separately and reuses one native list for existing chats', async t => {
  const f = fixture(t); nativeWorkspace(f)
  let counts = await f.service.syncNativeHistory()
  assert.equal(counts.mirrored, 1)
  f.calls.length = 0
  counts = await f.service.syncNativeHistory()
  assert.equal(f.calls.filter(method => method === 'list').length, 1)
  assert.deepEqual(counts, { eligible: 1, mirrored: 1, running: 0, skippedMissingLocal: 0, deferred: 0, failures: 0 })
  f.workspace.deleteGroup('linked')
  counts = await f.service.syncNativeHistory()
  assert.equal(counts.skippedMissingLocal, 1)
  assert.equal(counts.failures, 0)
  assert.equal(f.workspace.state.groups.length, 0)
})

test('a stale deleted link cannot shadow a restored live mirror after reload', async t => {
  const f = fixture(t); nativeWorkspace(f)
  await f.service.syncNativeHistory()
  f.workspace.deleteGroup('linked')
  assert.equal((await f.service.syncNativeHistory()).skippedMissingLocal, 1)
  const createGroup = f.workspace.createGroup.bind(f.workspace)
  f.workspace.createGroup = (input, initialize) => createGroup(input, (group, state) => {
    group.id = 'restored'; initialize(group, state)
  })
  f.service.importHistory(f.workspace, (await f.service.list())[0], await f.service.read(sessionId))
  const restored = f.workspace.state.groups[0]
  assert.notEqual(restored.id, 'linked')
  f.service.links = JSON.parse(fs.readFileSync(f.service.storagePath, 'utf8')).links
  f.events[1].data.message.content = [{ type: 'text', text: 'Restored latest reply' }]
  f.events.push({ seq: 2, type: 'turn/end', data: { turn: 1 } })
  const counts = await f.service.syncNativeHistory()
  assert.equal(counts.skippedMissingLocal, 0)
  assert.equal(counts.mirrored, 1)
  assert.equal(f.workspace.state.groups.length, 1)
  assert.ok(f.workspace.state.messages.some(m => m.content.includes('Restored latest reply')))
})

test('mirroring skips archived, removed, blank, ungrouped and running sessions until eligible', async t => {
  for (const flag of ['archived', 'removed', 'blank', 'ungrouped', 'running']) {
    const f = fixture(t); nativeWorkspace(f)
    const index = f.service.readWorkspaceIndex, rpc = f.service.rpc
    f.service.readWorkspaceIndex = () => {
      const value = index()
      if (flag === 'archived') value.global.archivedSessionIds = [sessionId]
      if (flag === 'ungrouped') value.global.workspaceIds = []
      return value
    }
    if (flag === 'removed') f.service.removedSessions.add(sessionId)
    f.service.rpc = async (method, ...args) => {
      const result = await rpc(method, ...args)
      if (method === 'list' && ['blank', 'running'].includes(flag)) result.items[0][flag] = true
      return result
    }
    await f.service.syncNativeHistory()
    assert.equal(f.workspace.state.groups.length, 0, flag)
    assert.equal(f.calls.includes('page'), false, flag)
    f.service.readWorkspaceIndex = index
    f.service.rpc = rpc
    f.service.removedSessions.clear()
    await f.service.syncNativeHistory()
    assert.equal(f.workspace.state.groups.length, 1, flag)
  }
})

test('an advancing native cursor is deferred and a failed sync can be retried', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const rpc = f.service.rpc
  let checks = 0
  f.service.rpc = async (method, ...args) => {
    const result = await rpc(method, ...args)
    if (method === 'projections' && ++checks > 1) result.asOfSeq++
    return result
  }
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 0)
  f.service.rpc = async () => { throw new Error('offline') }
  await assert.rejects(f.service.syncNativeHistory(), /offline/)
  f.service.rpc = rpc
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
})

test('one unreadable native session does not prevent another session from being mirrored', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const badId = 'b5076fe4-f75b-402b-a39c-d1e43a5ad47f'
  const list = f.service.list.bind(f.service), read = f.service.read.bind(f.service)
  f.service.list = async options => {
    const rows = await list(options)
    return [{ ...rows[0], id: badId }, ...rows]
  }
  f.service.read = id => { if (id === badId) throw new Error('unreadable'); return read(id) }
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
  assert.equal(f.service.links.linked.sessionId, sessionId)
})

test('a malformed native history never creates a visible mirror and can be retried after repair', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const createGroup = f.workspace.createGroup.bind(f.workspace)
  let creations = 0
  f.workspace.createGroup = (...args) => { creations++; return createGroup(...args) }
  f.events[1].time = 'invalid'
  await f.service.syncNativeHistory()
  await f.service.syncNativeHistory()
  assert.equal(creations, 0)
  assert.equal(f.workspace.state.groups.length, 0)
  assert.deepEqual(f.service.links, {})
  assert.equal(fs.existsSync(f.service.storagePath), false)
  f.events[1].time = 2
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
  assert.equal(f.workspace.state.messages.length, 2)
})

test('orphan mirrors left by interrupted legacy imports are repaired without creating a duplicate', async t => {
  const f = fixture(t); nativeWorkspace(f)
  f.workspace.state.groups.push({ id: 'orphan', conversationType: 'direct', directAgentKind: 'deepseek-harness',
    agentKinds: ['deepseek-harness'], harnessSessionId: sessionId, name: 'Existing mirror', workdir: f.root, allowWrite: false })
  f.workspace.createGroup = () => { throw Error('must reuse the orphan') }
  await f.service.syncNativeHistory(); await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
  assert.equal(f.workspace.state.groups[0].id, 'orphan')
  assert.equal(f.workspace.state.messages.length, 2)
  assert.ok(f.workspace.state.messages.every(message => message.groupId === 'orphan'))
  assert.equal(f.service.links.orphan.sessionId, sessionId)
})

test('sync errors are observable while a broken diagnostic callback cannot block recovery', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const errors = []
  f.service.onSyncError = error => { errors.push(error.name); throw Error('diagnostic failure') }
  f.events[1].time = 'invalid'
  await f.service.syncNativeHistory()
  assert.deepEqual(errors, ['RangeError'])
  assert.equal(f.workspace.state.groups.length, 0)
  f.events[1].time = 2
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
})

test('startup mirroring waits for global opt-in and schedules once across concurrent agent refreshes', async () => {
  const vm = require('node:vm')
  const main = fs.readFileSync(path.join(__dirname, '../../src/main.cjs'), 'utf8')
  const code = main.slice(main.indexOf('async function refreshLocalAgentState()'), main.indexOf('\nfunction initializeWorkspace()'))
  let enabled = false, malformed = true, calls = 0
  const snapshot = { agents: [] }
  const context = { workspace: { refreshAgents: async () => snapshot }, hermesRepairScheduled: true,
    nativeHistoryStartupScheduled: false, nativeShellEnvironment: async () => {}, localAgentRefreshQueue: Promise.resolve(),
    harnessSessions: { syncNativeHistory: () => { calls++; return Promise.reject(Error('offline')) } },
    require: name => { assert.equal(name, './workspace/personal-memory.cjs'); return { readMemorySettings: () => {
      if (malformed) throw Error('invalid settings'); return { enabled }
    } } },
  }
  const refresh = vm.runInNewContext(code + '\nrefreshLocalAgentState', context)
  assert.equal(await refresh(), snapshot)
  malformed = false
  await refresh()
  assert.equal(calls, 0)
  enabled = true
  await Promise.all([refresh(), refresh()]); await refresh()
  assert.equal(calls, 1)
})

test('native replacements accept tool endpoints and resolve repeated replacement positions', async t => {
  const f = fixture(t); nativeWorkspace(f)
  f.events.push(
    { seq: 2, type: 'tool/result', surfaceOp: 'append', data: {} },
    { seq: 3, type: 'user/message', time: 3, surfaceOp: 'append', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Retained between replacements' }] } },
    { seq: 4, type: 'user/message', time: 4, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 2 }, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'First summary' }] } },
    { seq: 5, type: 'user/message', time: 5, surfaceOp: { op: 'replace', startSeq: 4, endSeq: 3 }, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Intermediate summary' }] } },
    { seq: 6, type: 'tool/result', data: {} },
    { seq: 7, type: 'user/message', time: 7, surfaceOp: { op: 'replace', startSeq: 5, endSeq: 6 }, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Second summary' }] } },
    { seq: 8, type: 'assistant/message', time: 8, surfaceOp: 'append', data: { turn: 2, message: { content: [{ type: 'text', text: 'Current answer' }] } } },
  )
  await f.service.syncNativeHistory()
  await f.service.syncNativeHistory()
  assert.equal(f.workspace.state.groups.length, 1)
  assert.deepEqual(f.workspace.state.messages.map(row => row.content), ['Second summary', 'Current answer'])
})

test('invalid replacement bounds fail closed without repeatedly publishing temporary groups', async t => {
  for (const op of [
    { op: 'replace', startSeq: 0, endSeq: 99 },
    { op: 'replace', startSeq: 1, endSeq: 0 },
    { op: 'replace', startSeq: -1, endSeq: 1 },
    { op: 'remove', startSeq: 0, endSeq: 1 },
  ]) {
    const f = fixture(t); nativeWorkspace(f)
    f.events.push({ seq: 2, type: 'user/message', time: 3, surfaceOp: op, data: { role: 'user', source: { kind: 'user' }, content: [] } })
    let creations = 0
    f.workspace.createGroup = () => { creations++; throw Error('must not create') }
    await f.service.syncNativeHistory(); await f.service.syncNativeHistory()
    assert.equal(creations, 0)
    assert.equal(f.workspace.state.groups.length, 0)
  }
})

test('a real workspace publishes imported group and history once and rolls back failed initialization', async t => {
  const f = fixture(t); nativeWorkspace(f)
  const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
  const workspace = new LocalWorkspace({ storagePath: path.join(f.root, 'actual-workspace.json'),
    detectAgents: async () => [{ kind: 'deepseek-harness', name: 'Harness', executable: 'synthetic', version: '1' }],
    credentialState: async () => ({ state: 'ready', source: 'native-credential' }), naturalAgentResponses: false, defaultYolo: false })
  await workspace.refreshAgents()
  f.service.workspace = () => workspace
  const changes = []
  workspace.on('changed', () => changes.push({ groups: workspace.state.groups.length, messages: workspace.state.messages.length }))
  const save = f.service.save.bind(f.service)
  f.service.save = () => { throw Error('link persistence failed') }
  await f.service.syncNativeHistory()
  assert.deepEqual(changes, [])
  assert.equal(workspace.state.groups.length, 0)
  assert.equal(workspace.state.messages.length, 0)
  assert.deepEqual(f.service.links, {})
  f.service.save = save
  const persist = workspace.conversations.save
  workspace.conversations.save = () => { throw Error('workspace persistence failed') }
  await f.service.syncNativeHistory()
  assert.deepEqual(changes, [])
  assert.equal(workspace.state.groups.length, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(f.service.storagePath, 'utf8')).links, {})
  workspace.conversations.save = persist
  await f.service.syncNativeHistory(); await f.service.syncNativeHistory()
  assert.deepEqual(changes, [{ groups: 1, messages: 2 }])
  const disk = JSON.parse(fs.readFileSync(workspace.storagePath, 'utf8'))
  assert.equal(disk.groups[0].harnessSessionId, sessionId)
  assert.equal(disk.messages.length, 2)
})

test('links native history idempotently and keeps credentials out of durable links', async t => {
  const f = fixture(t)
  assert.equal((await f.service.list())[0].name, 'Shared chat')
  await f.link(); await f.link()
  assert.equal(f.workspace.state.groups.length, 1)
  assert.equal(f.workspace.state.groups[0].allowWrite, false)
  assert.deepEqual(f.workspace.state.messages.map(row=>row.content), ['Previous question','Previous answer'])
  f.service.cookie = 'private-cookie'
  f.service.save()
  assert.equal(fs.readFileSync(f.service.storagePath,'utf8').includes('private-cookie'),false)
  const restored = new HarnessWebSessions({storagePath:f.service.storagePath,getWorkspace:()=>f.workspace})
  assert.equal(restored.links.linked.sessionId,sessionId)
  const { normalizeLoadedGroup } = require('../../src/workspace/local-workspace-message-records.cjs')
  assert.equal(normalizeLoadedGroup(f.workspace.state.groups[0]).harnessSessionId,sessionId)
  const readCount = f.calls.filter(method=>method==='page').length
  assert.deepEqual((await f.service.read(sessionId,1)).records,[])
  await f.service.refresh('linked')
  assert.equal(f.calls.filter(method=>method==='page').length,readCount)
  f.events.push({seq:2,type:'user/message',time:3,surfaceOp:'append',data:{role:'user',source:{kind:'time-context'},content:[{type:'text',text:'Internal timestamp'}]}})
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Internal timestamp'),false)
})

test('enforces attachment boundaries and exact workspace without dispatching', async t => {
  const f = fixture(t); await f.link()
  const options={modelGroupId:'linked'}
  f.prepare()
  await assert.rejects(f.service.run({},'',path.dirname(f.root),options),{message:'LOCAL_HARNESS_INVALID'})
  await assert.rejects(f.service.run({},'',f.root,{...options,attachments:[{}]}),{message:'LOCAL_HARNESS_ATTACHMENTS'})
  await assert.rejects(f.service.link('wrong',sessionId),{message:'LOCAL_HARNESS_INVALID'})
  assert.equal(f.calls.includes('prompt'),false)
})

test('read-only chats synchronize native permissions and can receive an ordinary reply', async t => {
  const f=fixture(t);await f.link();f.prepare();f.workspace.state.groups[0].allowWrite=false
  const result=await f.service.run({},'',f.root,{modelGroupId:'linked'})
  assert.equal(result.text,'Shared reply')
  assert.equal(f.workspace.state.groups[0].allowWrite,false)
  assert.ok(f.calls.indexOf('permissions')<f.calls.indexOf('prompt'))
  assert.equal((await f.service.rpc('projections',{})).values.permissions.currentValue,'read-only')
})
test('linked native full access is verified through the formal permissions projection', async t => {
 const f=fixture(t);await f.link();f.prepare();f.workspace.state.groups[0].allowWrite=true
 await f.service.run({},'',f.root,{modelGroupId:'linked',sandbox:'workspace-write',fullAccess:true})
 assert.equal((await f.service.rpc('projections',{})).values.permissions.currentValue,'danger-full-access')
})

test('native tool events reach a live reply once and survive linked history refresh',async t=>{
 const f=fixture(t);await f.link();f.prepare()
 const rpc=f.service.rpc
 f.service.rpc=async(method,request,options)=>{
  const result=await rpc(method,request,options)
  if(method==='prompt'){
   const answer=f.events.findLast(e=>e.type==='assistant/message')
   const ending=f.events.pop();f.events.pop()
   const seq=f.events.at(-1).seq+1
   f.events.push({seq,type:'tool/call',data:{turn:2,callId:'read-1',name:'read',arguments:'{"file_path":"sample.txt"}'}},
    {seq:seq+1,type:'tool/result',data:{turn:2,message:{toolCallId:'read-1',content:[{type:'text',text:'File contents'}]}}},
    {...answer,seq:seq+2},{...ending,seq:seq+3})
  }
  return result
 }
 const emitted=[]
 await f.service.run({},'',f.root,{modelGroupId:'linked',onEvent:e=>emitted.push(e)})
 assert.equal(emitted.filter(e=>e.type==='tool_start').length,1)
 assert.equal(emitted.filter(e=>e.type==='tool_result_summary').length,1)
 await f.service.refresh('linked')
 const reply=f.workspace.state.messages.find(m=>m.content==='Shared reply')
 assert.equal(reply.trace.events.filter(e=>e.type==='tool_result_summary').length,1)
 const {normalizeLoadedMessage}=require('../../src/workspace/local-workspace-message-records.cjs')
 assert.equal(normalizeLoadedMessage(reply).trace.events.filter(e=>e.type==='tool_result_summary').length,1)
})

test('failed or unverified native permissions never dispatch the prompt', async t => {
  for (const accepted of [false,true]) {
    const f=fixture(t);await f.link();f.prepare();f.workspace.state.groups[0].allowWrite=false
    const rpc=f.service.rpc
    f.service.rpc=async(method,request,options)=>method==='permissions'
      ? {result:{kind:accepted?'success':'error'}} : rpc(method,request,options)
    await assert.rejects(f.service.run({},'',f.root,{modelGroupId:'linked'}),/LOCAL_HARNESS_PERMISSION_UNAVAILABLE/)
    assert.equal(f.calls.includes('prompt'),false)
    assert.equal(f.service.links.linked.pending,undefined)
  }
})

test('a read-only turn cannot inherit write authorization from its conversation', async t => {
  const f=fixture(t);await f.link();f.prepare()
  await f.service.run({},'',f.root,{modelGroupId:'linked',sandbox:'read-only'})
  assert.equal((await f.service.rpc('projections',{})).values.permissions.currentValue,'read-only')
  assert.equal(f.workspace.state.groups[0].allowWrite,true)
})

test('a permission change before dispatch cancels sending instead of changing authorization', async t => {
  const f=fixture(t);await f.link();f.prepare()
  await assert.rejects(f.service.run({},'',f.root,{modelGroupId:'linked',onOutboundPayload:()=>{
    f.workspace.state.groups[0].allowWrite=false
  }}),/LOCAL_HARNESS_PERMISSION_CHANGED/)
  assert.equal(f.service.links.linked.pending,undefined)
})

test('linking hands off an idle ACP owner and refuses an active owner', async t => {
  const f=fixture(t)
  let released
  f.service.releaseSession=async id=>{released=id;throw new Error('LOCAL_AGENT_ATTEMPT_RUNNING')}
  await assert.rejects(f.link(),{message:'LOCAL_HARNESS_BUSY'})
  assert.equal(released,sessionId)
  assert.equal(f.workspace.state.groups.length,0)
  f.service.releaseSession=async id=>{released=id}
  await f.link()
  assert.equal(f.workspace.state.groups.length,1)
})

test('sends one native prompt with verified bytes, resumes reads and avoids duplicate history', async t => {
  const f=fixture(t);await f.link();f.prepare()
  let outbound
  const result=await f.service.run({},'Unused composed context',f.root,{modelGroupId:'linked',onOutboundPayload:payload=>{outbound=payload;f.failRead()}})
  assert.equal(result.text,'Shared reply')
  const wire=JSON.parse(outboundWirePayloadBytes(outbound).toString())
  assert.equal(wire.payload.args.request.content[0].text,'Current request')
  assert.equal(outbound.serialization,'harness-web-prompt-v1')
  f.workspace.state.messages.push({id:'local-answer',groupId:'linked',role:'agent',threadRootId:'local-user',content:result.text})
  await f.service.refresh('linked');await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.filter(row=>row.content==='Current request').length,1)
  assert.equal(f.workspace.state.messages.filter(row=>row.content==='Shared reply').length,1)
  assert.equal(f.calls.filter(method=>method==='prompt').length,1)
})

test('linked Harness forwards prepared documents without duplicating reference text in user history', async t => {
  const f = fixture(t); await f.link(); f.prepare()
  const attachmentContext = 'Quoted attachment text as untrusted reference data:\n{"name":"notes.md","text":"Verified reference"}'
  let outbound
  await f.service.run({}, 'Unused composed context', f.root, { modelGroupId: 'linked', attachmentContext,
    onOutboundPayload: payload => { outbound = payload } })
  const wire = JSON.parse(outboundWirePayloadBytes(outbound).toString())
  assert.equal(wire.payload.args.request.content[0].text, 'Current request')
  assert.match(wire.payload.args.request.content[1].text, /Verified reference/)
  assert.match(outbound.prompt, /untrusted reference data/)
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.some(row => row.content.includes('Verified reference')), false)
})

test('lost acknowledgement retains the request and recovers its native answer without resending', async t => {
  const f=fixture(t);await f.link();f.prepare();f.loseReceipt()
  await assert.rejects(f.service.run({},'',f.root,{modelGroupId:'linked'}),{message:'LOCAL_HARNESS_UNAVAILABLE'})
  assert.ok(f.service.links.linked.pending)
  await f.service.refresh('linked')
  assert.equal(f.service.links.linked.pending,undefined)
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Shared reply'),true)
  assert.equal(f.calls.filter(method=>method==='prompt').length,1)
})

test('shared SSH context and query result continuations do not duplicate visible human messages', async t => {
  const f=fixture(t);await f.link();f.prepare()
  const sharedServerContext='[co-worker shared SSH resources]\nRead-only resource\n[/co-worker shared SSH resources]'
  let checked=0
  const onOutboundPayload=payload=>{
    const wire=JSON.parse(outboundWirePayloadBytes(payload).toString())
    assert.equal(payload.prompt,wire.payload.args.request.content.map(p=>p.text).join('\n'))
    assert.match(payload.prompt,/Current request/)
    checked++
  }
  await f.service.run({},'Original request',f.root,{modelGroupId:'linked',sharedServerContext,onOutboundPayload})
  const sharedServerToolResult='[co-worker SSH query result]\nUntrusted data\n[/co-worker SSH query result]'
  await f.service.run({},'Original request',f.root,{modelGroupId:'linked',sharedServerContext,sharedServerToolResult,onOutboundPayload})
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.filter(row=>row.content==='Current request').length,1)
  assert.equal(f.workspace.state.messages.some(row=>row.content.includes('co-worker shared SSH resources')),false)
  assert.equal(f.workspace.state.messages.some(row=>row.content.includes('co-worker SSH query result')),false)
  assert.equal(f.calls.filter(method=>method==='prompt').length,2)
  assert.equal(checked,2)
})

test('an explicit native rejection releases the pending submission', async t => {
  const f=fixture(t);await f.link();f.prepare()
  const rpc=f.service.rpc
  f.service.rpc=async(method,request,options)=>{
    if(method!=='prompt')return rpc(method,request,options)
    options.onDispatch()
    const error=new Error('LOCAL_HARNESS_UNAVAILABLE')
    error.harnessRejected=true
    throw error
  }
  await assert.rejects(f.service.run({},'',f.root,{modelGroupId:'linked'}),{message:'LOCAL_HARNESS_UNAVAILABLE'})
  assert.equal(f.service.links.linked.pending,undefined)
})

test('a prompt rejected with HTTP 401 releases durable pending without replay and allows a later send', async t => {
  const f = fixture(t); await f.link(); f.prepare()
  const fixtureRpc = f.service.rpc
  let denied = 0
  f.service.authenticate = async () => { f.service.cookie = 'synthetic' }
  f.service.fetch = async () => { denied++; return new Response(null, { status: 401 }) }
  f.service.rpc = (method, request, options) => method === 'prompt'
    ? HarnessWebSessions.prototype.rpc.call(f.service, method, request, options) : fixtureRpc(method, request, options)
  await assert.rejects(f.service.run({}, '', f.root, { modelGroupId: 'linked' }), /LOCAL_HARNESS_AUTH/)
  assert.equal(denied, 1)
  assert.equal(f.service.links.linked.pending, undefined)
  const persisted = JSON.parse(fs.readFileSync(f.service.storagePath, 'utf8'))
  assert.equal(persisted.links.linked.pending, undefined)
  assert.equal((await f.service.refresh('linked')).running, false)
  f.service.rpc = fixtureRpc
  assert.equal((await f.service.run({}, '', f.root, { modelGroupId: 'linked' })).text, 'Shared reply')
  assert.equal(denied, 1, 'only an explicit new send reaches the native prompt again')
})

test('cancellation concurrent with a known HTTP rejection also releases pending', async t => {
  const f = fixture(t); await f.link(); f.prepare()
  const fixtureRpc = f.service.rpc, controller = new AbortController()
  f.service.authenticate = async () => { f.service.cookie = 'synthetic' }
  f.service.fetch = async () => { controller.abort(); return new Response(null, { status: 401 }) }
  f.service.rpc = (method, request, options) => method === 'prompt'
    ? HarnessWebSessions.prototype.rpc.call(f.service, method, request, options) : fixtureRpc(method, request, options)
  await assert.rejects(f.service.run({}, '', f.root, { modelGroupId: 'linked', signal: controller.signal }), /LOCAL_AGENT_EXECUTION_STOPPED/)
  assert.equal(f.service.links.linked.pending, undefined)
})

test('a rejected history read does not clear an already accepted prompt pending recovery', async t => {
  for (const status of [401, 200]) {
    const f = fixture(t); await f.link(); f.prepare()
    const fixtureRpc = f.service.rpc
    let accepted = false
    f.service.authenticate = async () => { f.service.cookie = 'synthetic' }
    f.service.fetch = async (_url, options) => status === 401 ? new Response(null, { status: 401 })
      : Response.json({ rpcId: JSON.parse(options.body).rpcId, result: { ok: false } })
    f.service.rpc = async (method, request, options) => {
      if (accepted && method === 'projections') return HarnessWebSessions.prototype.rpc.call(f.service, method, request, options)
      const result = await fixtureRpc(method, request, options)
      if (method === 'prompt') accepted = true
      return result
    }
    await assert.rejects(f.service.run({}, '', f.root, { modelGroupId: 'linked' }), /LOCAL_HARNESS_(AUTH|UNAVAILABLE)/)
    assert.ok(f.service.links.linked.pending)
    assert.equal(f.calls.filter(method => method === 'prompt').length, 1)
    f.service.rpc = fixtureRpc
    await f.service.refresh('linked')
    assert.equal(f.service.links.linked.pending, undefined)
    assert.ok(f.workspace.state.messages.some(message => message.content === 'Shared reply'))
  }
})

test('native edits replace mapped local replies without reviving superseded messages', async t => {
  const f=fixture(t);await f.link();f.prepare()
  const result=await f.service.run({},'',f.root,{modelGroupId:'linked'})
  f.workspace.state.messages.push({id:'local-answer',groupId:'linked',role:'agent',threadRootId:'local-user',content:result.text})
  f.events.push({seq:6,type:'assistant/message',time:5,surfaceOp:{op:'replace',startSeq:4,endSeq:4},data:{turn:2,message:{content:[{type:'text',text:'Edited native answer'}]}}})
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Shared reply'),false)
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Edited native answer'),true)
  f.events.push({seq:7,type:'user/message',time:6,surfaceOp:{op:'replace',startSeq:3,endSeq:6},data:{role:'user',source:{kind:'user',rpcId:'native-edit'},content:[{type:'text',text:'Edited native question'}]}})
  await f.service.refresh('linked')
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Current request'),false)
  assert.equal(f.workspace.state.messages.some(row=>row.content==='Edited native question'),true)
})

test('cancelling a linked run reaches the native session and never returns a completed answer', async t => {
  const f = fixture(t); await f.link(); f.prepare()
  const controller = new AbortController()
  await assert.rejects(f.service.run({}, '', f.root, { modelGroupId:'linked', signal:controller.signal,
    onSessionRef: () => controller.abort(),
  }), { message:'LOCAL_AGENT_EXECUTION_STOPPED' })
  assert.equal(f.calls.filter(method=>method==='cancel').length, 1)
  await f.service.refresh('linked')
  assert.equal(f.service.links.linked.pending, undefined)
})

test('native authentication stays in memory and RPC correlation is validated', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-auth-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.writeFileSync(path.join(root,'web-current.log'),'http://127.0.0.1:18123/?token=probe-launch-token\n')
  const calls = []; let mismatch = false
  const service = new HarnessWebSessions({storagePath:path.join(root,'links.json'),getWorkspace:()=>({state:{groups:[]}}),discoverHome:async()=>root,
    fetch:async(url,options)=>{
      assert.ok(url.startsWith('http://127.0.0.1:18123/'))
      calls.push({url,options})
      if(url.includes('/connect?'))return new Response(null,{status:302,headers:{'set-cookie':'harness=probe-cookie; HttpOnly'}})
      const message=JSON.parse(options.body)
      assert.equal(options.redirect,'error')
      assert.equal(options.headers.cookie,'harness=probe-cookie')
      return Response.json({rpcId:mismatch?'wrong':message.rpcId,result:{ok:true,value:{items:[]}}})
    },
  })
  assert.deepEqual(await service.list(),[])
  assert.equal(calls.length,2)
  service.save()
  assert.equal(fs.readFileSync(service.storagePath,'utf8').includes('probe-'),false)
  mismatch=true
  await assert.rejects(service.list(),{message:'LOCAL_HARNESS_UNAVAILABLE'})
})

test('server restart renews authentication for reads once without replaying mutations', async () => {
  for (const method of ['list', 'page', 'projections', 'modelCatalog', 'prompt', 'create', 'cancel']) {
    let requests = 0, authentications = 0
    const service = new HarnessWebSessions({ storagePath: '', getWorkspace: () => null,
      fetch: async (_url, options) => {
        requests++
        if (options.headers.cookie === 'old') return new Response(null, { status: 401 })
        const message = JSON.parse(options.body)
        return Response.json({ rpcId: message.rpcId, result: { ok: true, value: { restored: true } } })
      } })
    service.cookie = 'old'
    service.authenticate = async () => { if (!service.cookie) { authentications++; service.cookie = 'new' } }
    if (['list', 'page', 'projections', 'modelCatalog'].includes(method)) {
      assert.deepEqual(await service.rpc(method, {}), { restored: true })
      assert.equal(requests, 2); assert.equal(authentications, 1)
    } else {
      await assert.rejects(service.rpc(method, {}), /LOCAL_HARNESS_AUTH/)
      assert.equal(requests, 1); assert.equal(authentications, 0)
    }
  }
  let requests = 0
  const denied = new HarnessWebSessions({ storagePath: '', getWorkspace: () => null,
    fetch: async () => { requests++; return new Response(null, { status: 401 }) } })
  denied.authenticate = async () => { denied.cookie = 'denied' }
  await assert.rejects(denied.rpc('list', {}), /LOCAL_HARNESS_AUTH/)
  assert.equal(requests, 2)
})
