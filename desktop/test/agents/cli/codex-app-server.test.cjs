const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough, Writable } = require('node:stream')
const { runAgent, shutdownCodexAppServers } = require('../../../src/agents/cli/cli-adapters.cjs')
const { outboundWirePayloadBytes } = require('../../../src/collaboration/outbound-payload.cjs')

function fixture() {
  const calls = []
  const children = []
  const launches = []
  let turn = 0
  const spawnFn = (command, args) => {
    launches.push({ command, args })
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.send = message => child.stdout.write(JSON.stringify(message) + '\n')
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true }
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      const message = JSON.parse(bytes.toString())
      calls.push(message)
      const respond = result => child.send({ id: message.id, result })
      if (message.method === 'initialize') respond({})
      if (message.method === 'thread/start' || message.method === 'thread/resume') respond({ thread: { id: 'thread-1' } })
      if (message.method === 'turn/start') {
        turn++
        respond({ turn: { id: `turn-${turn}` } })
        child.send({ method: 'item/started', params: { threadId: 'thread-1', item: { id: `answer-${turn}`, type: 'agentMessage', phase: 'final_answer', text: '' } } })
        child.send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: `answer-${turn}`, delta: 'Hello ' } })
      }
      if (message.method === 'turn/steer') respond({ turnId: `turn-${turn}` })
      if (message.method === 'turn/interrupt') {
        respond({})
        child.send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: `turn-${turn}`, status: 'interrupted' } } })
      }
      done()
    } })
    children.push(child)
    return child
  }
  const complete = () => {
    const child = children.at(-1)
    child.send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: `answer-${turn}`, delta: 'world' } })
    child.send({ method: 'item/completed', params: { threadId: 'thread-1', item: { id: `answer-${turn}`, type: 'agentMessage', phase: 'final_answer', text: 'Hello world' } } })
    child.send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: `turn-${turn}`, status: 'completed' } } })
  }
  return { calls, children, launches, spawnFn, complete }
}

const agent = { kind: 'codex', executable: 'codex', appServerAvailable: true }

test('paginated shared threads resume without hydrating full history or creating a replacement thread', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture()
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  const pending = runAgent(agent, 'Continue', process.cwd(), { spawnFn: f.spawnFn, sessionRef: 'thread-1',
    codexSharedThread: true, codexPaginatedHistory: true,
    onInteractiveReady: value => { if (value) ready() } })
  await initialized
  const resumed = f.calls.find(c => c.method === 'thread/resume')
  assert.equal(resumed.params.threadId, 'thread-1')
  assert.equal(resumed.params.excludeTurns, true)
  assert.equal(f.calls.some(c => c.method === 'thread/start'), false)
  f.complete()
  assert.equal((await pending).sessionRef, 'thread-1')
})

test('native dynamic memory tools dispatch only to the active thread and turn', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture(), seen = [], audit = []
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  const pending = runAgent(agent, 'Recall', process.cwd(), { spawnFn:f.spawnFn,
    onEvent:event=>audit.push(event),
    memoryTools:{tools:[{type:'function',name:'veil_read_conversation',description:'read',inputSchema:{type:'object'}}],call:async (name,args)=>{seen.push([name,args]);return {messages:[{role:'agent',text:'verified'}]}}},
    onInteractiveReady: value=>{if(value)ready()} })
  await initialized
  const params={threadId:'thread-1',turnId:'turn-1',callId:'call-1',tool:'veil_read_conversation',arguments:{conversation:'handle',cursor:''}}
  f.children[0].send({id:900,method:'item/tool/call',params})
  f.children[0].send({id:901,method:'item/tool/call',params:{...params,threadId:'wrong'}})
  for(let i=0;i<30&&!f.calls.some(c=>c.id===901);i++)await new Promise(r=>setTimeout(r,5))
  assert.equal(seen.length,1)
  assert.ok(audit.some(e=>e.title==='veil_read_conversation'&&e.type==='tool_start'))
  assert.ok(audit.some(e=>e.title==='veil_read_conversation'&&e.type==='tool_result_summary'&&e.status==='completed'))
  assert.equal(f.calls.find(c=>c.id===900).result.success,true)
  assert.equal(f.calls.find(c=>c.id===901).result.success,false)
  assert.equal(f.calls.find(c=>c.method==='thread/start').params.dynamicTools.length,1)
  f.complete();await pending
})

test('adding dynamic tools rebuilds an old private session using the supplied full context', async t => {
  t.after(shutdownCodexAppServers)
  const f=fixture();let ready
  const initialized=new Promise(resolve=>{ready=resolve})
  let recovered=0
  const pending=runAgent(agent,'short continuation',process.cwd(),{spawnFn:f.spawnFn,sessionRef:'old-thread',
    memoryTools:{tools:[],call:async()=>({})},onSessionInvalidated:async()=>{recovered++;return {prompt:'Full original context and request'}},
    onInteractiveReady:value=>{if(value)ready()}})
  await initialized
  assert.equal(recovered,1)
  assert.ok(f.calls.some(c=>c.method==='thread/start'))
  assert.equal(f.calls.some(c=>c.method==='thread/resume'),false)
  assert.equal(f.calls.find(c=>c.method==='turn/start').params.input[0].text,'Full original context and request')
  f.complete();await pending
})

test('permission continuations without a context rebuild retain their native session', async t => {
  t.after(shutdownCodexAppServers)
  const f=fixture();let ready
  const initialized=new Promise(resolve=>{ready=resolve})
  const pending=runAgent(agent,'Continue approved operation',process.cwd(),{spawnFn:f.spawnFn,sessionRef:'old-thread',
    memoryTools:{tools:[],call:async()=>({})},onSessionInvalidated:async()=>null,
    onInteractiveReady:value=>{if(value)ready()}})
  await initialized
  assert.equal(f.calls.find(c=>c.method==='thread/resume').params.threadId,'old-thread')
  assert.equal(f.calls.some(c=>c.method==='thread/start'),false)
  f.complete();await pending
})

test('native safety blocks stop immediately, including misleading retry notifications', async t => {
  t.after(shutdownCodexAppServers)
  for (const mode of ['completed', 'notification', 'retry-notification']) {
    const f = fixture()
    const events = []
    let ready
    const initialized = new Promise(resolve => { ready = resolve })
    const pending = runAgent(agent, 'Test safety error handling', process.cwd(), { spawnFn: f.spawnFn,
      onEvent: event => events.push(event), onInteractiveReady: value => { if (value) ready() } })
    await initialized
    f.children[0].send({ method: 'item/started', params: { threadId: 'thread-1', item: {
      id: 'read-tool', type: 'commandExecution', command: 'read example.txt', status: 'inProgress',
    } } })
    const error = { message: 'This request was blocked by our safety systems. Reason: Potentially unintended activity.', codex_error_info: 'misalignment_policy_violation' }
    if (mode !== 'completed') f.children[0].send({ method: 'error', params: { threadId: 'thread-1', willRetry: mode === 'retry-notification', error } })
    else f.children[0].send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } } })
    await assert.rejects(pending, caught => caught.code === 'LOCAL_AGENT_SAFETY_BLOCKED')
    assert.equal(f.calls.filter(call => call.method === 'turn/start').length, 1)
    assert.equal(events.some(event => event.title === 'Reconnecting'), false)
    assert.equal(events.at(-1).status, 'failed')
    await shutdownCodexAppServers()
  }
})

test('full access requires both write opt-in and the explicit full-access flag', async t => {
  t.after(shutdownCodexAppServers)
  for (const writable of [false, true]) {
    const f = fixture()
    let ready
    const initialized = new Promise(resolve => { ready = resolve })
    const result = runAgent(agent, 'Test permissions', process.cwd(), { spawnFn: f.spawnFn,
      sandbox: writable ? 'workspace-write' : 'read-only', codexFullAccess: true,
      onInteractiveReady: value => { if (value) ready() },
    })
    await initialized
    assert.equal(f.calls.find(c => c.method === 'thread/start').params.sandbox, writable ? 'danger-full-access' : 'read-only')
    assert.deepEqual(f.calls.find(c => c.method === 'turn/start').params.sandboxPolicy,
      writable ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false })
    assert.equal(f.calls.find(c => c.method === 'turn/start').params.approvalPolicy, 'never')
    f.complete(); await result
    await shutdownCodexAppServers()
  }
})

test('preserves subscription exhaustion from native errors, including a preceding error notification', async t => {
  t.after(shutdownCodexAppServers)
  for (const separate of [false, true]) {
    const f = fixture()
    let ready
    const initialized = new Promise(resolve => { ready = resolve })
    const pending = runAgent(agent, 'Test quota', process.cwd(), { spawnFn: f.spawnFn,
      onInteractiveReady: value => { if (value) ready() } })
    await initialized
    const error = { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usage_limit_exceeded' }
    if (separate) f.children[0].send({ method: 'error', params: { threadId: 'thread-1', willRetry: false, error } })
    f.children[0].send({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', ...(!separate ? { error } : {}) } } })
    await assert.rejects(pending, caught => caught.code === 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED'
      && caught.diagnostic.includes('usage limit'))
  }
})

test('standalone Codex disables the desktop tool connection without changing native config', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-local-tools-'))
  t.after(async () => { await shutdownCodexAppServers(); fs.rmSync(home, { recursive: true, force: true }) })
  const config = '[mcp_servers.tolaria]\ncommand = "desktop-tool"\n'
  fs.writeFileSync(path.join(home, 'config.toml'), config)
  const f = fixture()
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  const pending = runAgent(agent, 'Test', process.cwd(), { spawnFn: f.spawnFn, env: { CODEX_HOME: home }, onInteractiveReady: value => { if (value) ready() } })
  await initialized
  assert.equal(f.launches[0].args.includes('mcp_servers.tolaria.enabled=false'), true)
  assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), config)
  f.complete()
  await pending
})

test('normal Codex entry streams text before completion, accepts steering and reuses its native session', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture()
  const events = []
  const outbound = []
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  let control
  const options = { spawnFn: f.spawnFn, sandbox: 'read-only', model: 'native-test-model', reasoningEffort: 'low',
    onEvent: event => events.push(event), onOutboundPayload: value => outbound.push(value),
    onInteractiveReady: value => { if (value) { control = value; ready() } },
  }
  const result = runAgent(agent, 'Original prompt', process.cwd(), options)
  await initialized
  assert.equal(events.some(event => event.type === 'answer_delta' && event.delta.includes('Hello')), true)
  await control.steer('Check tests first')
  assert.equal(f.calls.find(call => call.method === 'turn/steer').params.expectedTurnId, 'turn-1')
  assert.equal(f.calls.find(call => call.method === 'thread/start').params.sandbox, 'read-only')
  assert.deepEqual(f.calls.find(call => call.method === 'turn/start').params.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(outbound[0].serialization, 'codex-app-server-turn-v1')
  assert.equal(JSON.parse(outboundWirePayloadBytes(outbound[1]).toString()).params.input[0].text, 'Check tests first')
  f.complete()
  const first = await result
  assert.equal(first.text, 'Hello world')
  assert.equal(first.sessionRef, 'thread-1')
  let resumedReady
  const resumed = new Promise(resolve => { resumedReady = resolve })
  const next = runAgent(agent, 'Continue', process.cwd(), { ...options, sessionRef: first.sessionRef, onInteractiveReady: value => { if (value) resumedReady() } })
  await resumed
  assert.equal(f.children.length, 1)
  f.complete()
  assert.equal((await next).text, 'Hello world')
})

test('abort interrupts the active native turn and releases the interactive control', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture()
  const controller = new AbortController()
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  let cleared = false
  const result = runAgent(agent, 'Wait', process.cwd(), { spawnFn: f.spawnFn, signal: controller.signal,
    onInteractiveReady: value => { if (value) ready(); else cleared = true },
  })
  await initialized
  controller.abort()
  await assert.rejects(result, { message: 'LOCAL_AGENT_EXECUTION_STOPPED' })
  assert.equal(f.calls.some(call => call.method === 'turn/interrupt'), true)
  assert.equal(cleared, true)
})

test('write-enabled turns restrict writes to their workspace and omit user messages from tools', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture()
  const events = []
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  const result = runAgent(agent, 'Edit this workspace', process.cwd(), { spawnFn: f.spawnFn, sandbox: 'workspace-write',
    onEvent: event => events.push(event), onInteractiveReady: value => { if (value) ready() },
  })
  await initialized
  assert.deepEqual(f.calls.find(call => call.method === 'turn/start').params.sandboxPolicy,
    { type: 'workspaceWrite', writableRoots: [process.cwd()], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true })
  assert.equal(f.calls.find(call => call.method === 'turn/start').params.approvalPolicy, 'on-request')
  const request = (id, params) => f.children[0].send({ id, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', cwd: process.cwd(), ...params } })
  request('scoped', {})
  request('outside', { cwd: require('node:path').parse(process.cwd()).root })
  request('network', { networkApprovalContext: { host: 'example.com' } })
  request('wrong-thread', { threadId: 'another-thread' })
  assert.equal(f.calls.find(call => call.id === 'scoped').result.decision, 'accept')
  for (const id of ['outside', 'network', 'wrong-thread']) assert.equal(f.calls.find(call => call.id === id).result.decision, 'decline')
  f.children[0].send({ method: 'item/completed', params: { threadId: 'thread-1', item: { id: 'user', type: 'userMessage', text: 'Edit this workspace' } } })
  assert.equal(events.some(event => event.id === 'user'), false)
  f.complete()
  await result
})

test('native retry warnings do not prematurely end a running turn', async t => {
  t.after(shutdownCodexAppServers)
  const f = fixture()
  const events = []
  let ready
  const initialized = new Promise(resolve => { ready = resolve })
  const result = runAgent(agent, 'Test retry', process.cwd(), { spawnFn: f.spawnFn,
    onEvent: event => events.push(event), onInteractiveReady: value => { if (value) ready() },
  })
  await initialized
  f.children[0].send({ method: 'error', params: { threadId: 'thread-1', willRetry: true, error: { message: 'Reconnecting' } } })
  assert.equal(events.some(event => event.type === 'warning' && event.status === 'waiting'), true)
  f.complete()
  assert.equal((await result).outcome, 'completed')
})
