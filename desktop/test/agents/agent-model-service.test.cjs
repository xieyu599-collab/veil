const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { AgentModelService } = require('../../src/agents/agent-model-service.cjs')
const { readNativeModels } = require('../../src/agents/native-model-catalog.cjs')
const { invocation } = require('../../src/agents/cli/cli-invocations.cjs')
const { registerAgentModelIpc } = require('../../src/shell/main-ipc.cjs')
const { spawn } = require('node:child_process')
const { runAgent, shutdownAcpSessionRuntime } = require('../../src/agents/cli/cli-adapters.cjs')

const models = [{ id: 'native-a', name: 'Model A', efforts: ['low', 'high'], default: true }, { id: 'native-b', name: 'Model B', efforts: [], default: false }]
function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-models-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const config = { storagePath: path.join(root, 'preferences.json'), discover: async () => ({ supported: true, models }), groupExists: id => ['g1', 'g2'].includes(id), ...options }
  return { service: new AgentModelService(config), config }
}
const choice = (kind, modelId, extra = {}) => ({ kind, modelId, effort: '', ...extra })

test('linked native sessions keep their model until explicitly overridden or opted into global defaults', async t => {
  let nativeModel = 'native-b', unavailable = false
  const { service, config } = setup(t, { sessionCatalog: async query => query.groupId === 'g1'
    ? { supported: true, nativeSession: true, models, nativeModel, nativeEffort: '', ...(unavailable ? { error: 'unavailable' } : {}) } : null })
  const query = { kind: 'deepseek-harness', groupId: 'g1' }
  await service.set(choice(query.kind, 'native-a'))
  assert.equal((await service.get(query)).modelId, 'native-b')
  assert.equal((await service.get(query)).nativeFollow, true)
  assert.equal((await service.get(query)).inherited, false)
  assert.equal((await service.resolve(query)).model, '')
  await service.set({ ...query, modelId: 'native-a', effort: 'high' })
  const task = service.capture('g1', 'running-native')
  nativeModel = 'native-a'
  await service.set({ ...query, modelId: 'native-b', effort: '' })
  assert.equal((await service.resolve(query, task)).model, 'native-a')
  assert.equal((await service.resolve(query)).model, 'native-b')
  assert.equal((await service.get(query)).nativeModel, 'native-a')
  await service.set({ ...query, modelId: '', effort: '', inherit: true })
  assert.equal((await service.get(query)).inherited, true)
  assert.equal((await service.resolve(query)).model, 'native-a')
  assert.equal((await new AgentModelService(config).get(query)).inherited, true)
  await service.set(choice(query.kind, 'native-b'))
  assert.equal((await service.resolve(query)).model, 'native-b')
  await service.set({ ...query, modelId: '', effort: '' })
  assert.equal((await service.resolve(query)).model, '')
  assert.equal((await service.get(query)).modelId, nativeModel)
  unavailable = true
  assert.equal((await service.get(query)).error, 'unavailable')
  await assert.rejects(service.resolve(query), /LOCAL_MODEL_UNAVAILABLE/)
  await assert.rejects(service.set({ ...query, modelId: 'native-b', effort: '' }), /LOCAL_MODEL_UNAVAILABLE/)
})

test('linked models validate against their own catalog rather than the ACP profile', async t => {
  let cliCalls = 0
  const { service } = setup(t, {
    discover: async () => { cliCalls++; return { supported: true, models } },
    sessionCatalog: async query => query.groupId ? { supported: true, nativeSession: true,
      models: [{ id: 'relay/model', name: 'Relay · Model', efforts: [] }], nativeModel: 'relay/model' } : null,
  })
  const query = { kind: 'deepseek-harness', groupId: 'g1' }
  assert.deepEqual((await service.get(query)).models.map(m => m.id), ['relay/model'])
  await assert.rejects(service.set({ ...query, modelId: 'native-a', effort: '' }), /LOCAL_MODEL_UNAVAILABLE/)
  await service.set({ ...query, modelId: 'relay/model', effort: '' })
  assert.equal((await service.resolve(query)).model, 'relay/model')
  assert.equal(cliCalls, 0)
})

test('conversation overrides, native default, inheritance and persisted restart', async t => {
  const { service, config } = setup(t)
  await service.set(choice('claude', 'native-a'))
  assert.equal((await service.get({ kind: 'claude', groupId: 'g1' })).modelId, 'native-a')
  await service.set(choice('claude', 'native-b', { groupId: 'g1' }))
  assert.equal((await service.get({ kind: 'claude', groupId: 'g1' })).modelId, 'native-b')
  assert.equal((await service.get({ kind: 'claude', groupId: 'g2' })).modelId, 'native-a')
  await service.set(choice('claude', '', { groupId: 'g1' }))
  assert.equal((await service.get({ kind: 'claude', groupId: 'g1' })).inherited, false)
  await service.set(choice('claude', '', { groupId: 'g1', inherit: true }))
  assert.equal((await new AgentModelService(config).get({ kind: 'claude', groupId: 'g1' })).modelId, 'native-a')
})

test('account and relay choices remain separate and running tasks freeze all sources and Agents', async t => {
  const { service } = setup(t)
  await service.set(choice('codex', 'native-a', { source: 'account', effort: 'high' }))
  await service.set(choice('codex', 'native-b', { source: 'relay' }))
  await service.set(choice('claude', 'native-a'))
  const before = service.capture('g1', 'running')
  await service.set(choice('codex', 'native-b', { source: 'account' }))
  await service.set(choice('claude', 'native-b'))
  assert.equal((await service.resolve({ kind: 'codex', source: 'account', groupId: 'g1' }, before)).model, 'native-a')
  assert.equal((await service.resolve({ kind: 'codex', source: 'relay', groupId: 'g1' }, before)).model, 'native-b')
  assert.equal(service.choice({ kind: 'claude' }, service.capture('g1', 'running')).modelId, 'native-a')
  assert.equal(service.choice({ kind: 'claude' }, service.capture('g1', 'next')).modelId, 'native-b')
})

test('catalog discovery coalesces and caches; unknown models and unsupported efforts are rejected', async t => {
  let calls = 0
  const { service } = setup(t, { discover: async () => { calls++; return { supported: true, models } } })
  await Promise.all([service.get({ kind: 'codex' }), service.get({ kind: 'codex', groupId: 'g1' })])
  assert.equal(calls, 1)
  await assert.rejects(service.set(choice('codex', 'invented')), /LOCAL_MODEL_UNAVAILABLE/)
  await assert.rejects(service.set(choice('codex', 'native-b', { effort: 'high' })), /LOCAL_MODEL_UNAVAILABLE/)
  assert.equal(calls, 1)
  await service.get({ kind: 'codex', refresh: true })
  assert.equal(calls, 2)
})

test('renderer cannot provide executable, environment, credentials, unknown group or malformed model', async t => {
  const { service } = setup(t)
  for (const extra of [{ executable: 'cmd.exe' }, { env: { KEY: 'secret' } }, { token: 'secret' }, { groupId: '../unknown' }, { source: 'other' }]) {
    await assert.rejects(service.get({ kind: 'codex', ...extra }), /LOCAL_MODEL_REQUEST_INVALID/)
  }
  await assert.rejects(service.set(choice('claude', '--dangerous')), /LOCAL_MODEL_REQUEST_INVALID/)
  await assert.rejects(service.set(choice('claude', 'a\n--dangerous')), /LOCAL_MODEL_REQUEST_INVALID/)
  await service.set(choice('claude', 'native-a'))
  assert.deepEqual(JSON.parse(fs.readFileSync(service.storagePath)), { '["","claude",""]': { modelId: 'native-a', effort: '' } })
})

test('explicit custom model IDs persist and reach only native CLI model arguments', async t => {
  const { service, config } = setup(t)
  await service.set({ ...choice('codex', 'provider/new-model', { source: 'relay' }), custom: true })
  const value = await service.resolve({ kind: 'codex', source: 'relay' })
  assert.equal(value.model, 'provider/new-model')
  assert.equal((await new AgentModelService(config).get({ kind: 'codex', source: 'relay' })).custom, true)
  for (const id of ['--dangerous', 'x\n--flag', 'model with space']) {
    await assert.rejects(service.set({ ...choice('codex', id), custom: true }), /LOCAL_MODEL_REQUEST_INVALID/)
  }
  await assert.rejects(service.set({ ...choice('hermes', 'other-model'), custom: true }), /LOCAL_MODEL_REQUEST_INVALID/)
  await assert.rejects(service.set({ ...choice('codex', 'new-model'), custom: true, effort: 'high' }), /LOCAL_MODEL_UNAVAILABLE/)
})

test('native configured models remain selectable when the bundled list is older', async () => {
  const calls = []
  const value = await readNativeModels({ kind: 'codex', executable: 'codex' }, { CODEX_HOME: os.tmpdir() }, {
    spawnFn: nativeSpawn(m => !m.id ? null : ({ id: m.id, result: m.id === 1 ? {} : m.id === 2
      ? { config: { model: 'new-native-model', model_reasoning_effort: 'high' } }
      : { data: [{ model: 'older-model' }] } }), calls),
  })
  assert.deepEqual(value.models.map(model => model.id), ['new-native-model', 'older-model'])
  assert.equal(value.models[0].default, true)
})

test('unavailable catalog preserves selection and blocks execution instead of substituting a model', async t => {
  let failed = false
  const { service } = setup(t, { discover: async () => { if (failed) throw new Error('private diagnostic'); return { supported: true, models } } })
  await service.set(choice('codex', 'native-a'))
  failed = true; service.cache.clear()
  assert.equal((await service.get({ kind: 'codex' })).error, 'unavailable')
  await assert.rejects(service.resolve({ kind: 'codex', source: 'account' }), /LOCAL_MODEL_UNAVAILABLE/)
})

function nativeSpawn(respond, calls) {
  return () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.kill = () => { child.killed = true }
    child.stdin.on('data', chunk => {
      const message = JSON.parse(String(chunk)); calls.push(message)
      const response = respond(message)
      if (response) queueMicrotask(() => child.stdout.write(JSON.stringify(response) + '\n'))
    })
    return child
  }
}

test('native Codex model discovery paginates without a model turn and strips raw metadata', async () => {
  const calls = []
  const spawnFn = nativeSpawn(m => !m.id ? null : ({ id: m.id, result: m.id === 1 ? {} : m.id === 2 ? { config: { model: 'native-a', model_reasoning_effort: 'high', api_key: 'secret' } } : {
    data: [{ model: m.params.cursor ? 'native-b' : 'native-a', displayName: 'A', token: 'secret', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
    nextCursor: m.params.cursor ? null : 'page2', email: 'private@example.com',
  } }), calls)
  const value = await readNativeModels({ kind: 'codex', executable: 'codex' }, { CODEX_HOME: os.tmpdir() }, { spawnFn })
  assert.deepEqual(value.models.map(m => m.id), ['native-a', 'native-b'])
  assert.deepEqual(calls.map(m => m.method), ['initialize', 'initialized', 'config/read', 'model/list', 'model/list'])
  assert.equal(value.nativeModel, 'native-a'); assert.equal(value.nativeEffort, 'high')
  assert.doesNotMatch(JSON.stringify(value), /secret|token|email|private/)
})

test('Claude control initialize returns native aliases without submitting any prompt', async () => {
  const calls = []
  const value = await readNativeModels({ kind: 'claude', executable: 'claude' }, {}, { cwd: os.tmpdir(), spawnFn: nativeSpawn(m => ({
    type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { models: [{ value: 'native-a', displayName: 'A', account: 'private' }] } },
  }), calls) })
  assert.equal(value.models[0].id, 'native-a')
  assert.equal(calls.length, 1); assert.equal(calls[0].request.subtype, 'initialize')
})

test('ACP metadata discovery only initializes an empty session and does not prompt', async () => {
  const calls = []
  const value = await readNativeModels({ kind: 'hermes', executable: 'hermes' }, {}, { cwd: os.tmpdir(), spawnFn: nativeSpawn(m => ({
    jsonrpc: '2.0', id: m.id, result: m.id === 1 ? { protocolVersion: 1 } : { sessionId: 'empty', models: { currentModelId: 'provider:native-a', availableModels: [{ modelId: 'provider:native-a', name: 'A' }] } },
  }), calls) })
  assert.equal(value.models[0].default, true)
  assert.deepEqual(calls.map(m => m.method), ['initialize', 'session/new'])
})

test('unresponsive native discovery is bounded and terminates its process', async () => {
  let killed = false
  const spawnFn = () => { const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { killed = true }; return child }
  await assert.rejects(readNativeModels({ kind: 'claude', executable: 'claude' }, {}, { cwd: os.tmpdir(), spawnFn, timeoutMs: 5 }), /LOCAL_MODEL_CATALOG_UNAVAILABLE/)
  assert.equal(killed, true)
})

test('native CLI parameters include chosen models on fresh and resumed sessions', () => {
  for (const ref of ['', 'existing-context']) {
    const args = invocation('codex', 'codex', os.tmpdir(), ref, { model: 'native-a', reasoningEffort: 'high' }).args
    assert.equal(args[args.indexOf('--model') + 1], 'native-a')
    assert.ok(args.includes('model_reasoning_effort="high"'))
    for (const kind of ['claude', 'workbuddy', 'hermes']) {
      const spec = invocation(kind, kind, os.tmpdir(), ref, { model: 'native-a', hermesAcpAvailable: false })
      assert.equal(spec.args[spec.args.indexOf('--model') + 1], 'native-a')
      if (ref) assert.ok(spec.args.includes(ref))
    }
  }
})

test('model IPC enforces arity before calling the main service', async () => {
  const handlers = new Map(); const service = { get: async input => input }
  registerAgentModelIpc({ registerTrustedHandle: (name, callback) => handlers.set(name, callback), getAgentModels: () => service })
  assert.throws(() => handlers.get('local-agent-models:get')({}, 'extra'), /LOCAL_MODEL_REQUEST_INVALID/)
  assert.deepEqual(await handlers.get('local-agent-models:get')({ kind: 'codex' }), { kind: 'codex' })
})

test('ACP switches the native session before prompting, preserves context and restores native default', { timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-model-acp-'))
  t.after(async () => { await shutdownAcpSessionRuntime(); fs.rmSync(root, { recursive: true, force: true }) })
  const program = `
    const send=m=>console.log(JSON.stringify(m)); let model='native-a', count=0;
    require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
      const m=JSON.parse(line); let result={};
      if(m.method==='initialize')result={protocolVersion:1,agentCapabilities:{}};
      else if(m.method==='session/new')result={sessionId:'preserved',models:{currentModelId:model,availableModels:[{modelId:'native-a',name:'A'},{modelId:'native-b',name:'B'}]}};
      else if(m.method==='session/set_model')model=m.params.modelId;
      else if(m.method==='session/prompt'){
        count++;send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'preserved',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:model+':'+count}}}});
        result={stopReason:'end_turn'};
      }
      if(m.id!=null)send({jsonrpc:'2.0',id:m.id,result});
    });`
  const spawnFn = (_command, _args, options) => spawn(process.execPath, ['-e', program], options)
  const agent = { kind: 'hermes', executable: process.execPath, acpAvailable: true }
  const options = { spawnFn, acpPersistenceKey: 'model-switch-test', hermesAcpAvailable: true }
  const first = await runAgent(agent, 'first', root, { ...options, model: 'native-a' })
  assert.equal(first.text, 'native-a:1')
  const second = await runAgent(agent, 'second', root, { ...options, model: 'native-b', sessionRef: first.sessionRef, sessionTransport: 'acp' })
  assert.equal(second.text, 'native-b:2'); assert.equal(second.sessionRef, first.sessionRef)
  const restored = await runAgent(agent, 'third', root, { ...options, model: '', modelDefault: 'native-a', sessionRef: second.sessionRef, sessionTransport: 'acp' })
  assert.equal(restored.text, 'native-a:3')
  await assert.rejects(runAgent(agent, 'must not prompt', root, { ...options, model: 'missing', sessionRef: restored.sessionRef, sessionTransport: 'acp' }), /LOCAL_MODEL_UNAVAILABLE/)
})

test('ACP config model acknowledgements must confirm the exact requested route before a prompt', { timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-model-config-'))
  t.after(async () => { await shutdownAcpSessionRuntime(); fs.rmSync(root, { recursive: true, force: true }) })
  for (const behavior of ['accepted', 'unchanged', 'unknown', 'missing']) {
    const prompted = path.join(root, behavior)
    const program = `
      const fs=require('node:fs'),send=m=>console.log(JSON.stringify(m));let model='["official","flash"]';
      const state=()=>({configOptions:[{id:'model',type:'select',currentValue:model,options:[{value:'["official","flash"]',name:'Flash'},{value:'["relay","gpt"]',name:'GPT'}]}]});
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const m=JSON.parse(line);let result={};
        if(m.method==='initialize')result={protocolVersion:1,agentCapabilities:{}};
        else if(m.method==='session/new')result={sessionId:'config-model',...state()};
        else if(m.method==='session/set_config_option'){
          if(${JSON.stringify(behavior)}==='accepted')model=m.params.value;
          if(${JSON.stringify(behavior)}==='unknown')model='not-a-model';
          result=${JSON.stringify(behavior)}==='missing'?{}:state();
        }else if(m.method==='session/prompt'){
          fs.writeFileSync(${JSON.stringify(prompted)},'prompt');
          send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'config-model',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Reply'}}}});
          result={stopReason:'end_turn'};
        }
        if(m.id!=null)send({jsonrpc:'2.0',id:m.id,result});
      });`
    const options = { model: 'relay/gpt', acpPersistenceKey: `config-${behavior}`,
      spawnFn: (_command, _args, childOptions) => spawn(process.execPath, ['-e', program], childOptions) }
    const pending = runAgent({ kind: 'deepseek-harness', executable: process.execPath }, 'Only selected model', root, options)
    if (behavior === 'accepted') assert.equal((await pending).text, 'Reply')
    else await assert.rejects(pending, /LOCAL_MODEL_UNAVAILABLE/)
    assert.equal(fs.existsSync(prompted), behavior === 'accepted')
  }
})
