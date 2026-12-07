const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { readNativeModels, readWorkBuddyModels } = require('../../src/agents/native-model-catalog.cjs')
const { AgentModelService } = require('../../src/agents/agent-model-service.cjs')
const { workBuddyEnvironment, workBuddyCredentialState } = require('../../src/agents/cli/workbuddy-runtime.cjs')
const { runAgent } = require('../../src/agents/cli/cli-adapters.cjs')
const { failedAgentProcessError } = require('../../src/agents/cli/cli-process-support.cjs')
const { executable } = require('../support/cli-adapters-test-helpers.cjs')

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-wb-models-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, env: {}, cwd: home }
}
function probe(t, respond) {
  const calls = [], state = { killed: false }
  const spawnFn = (command, args) => {
    state.args = args
    const child = new EventEmitter()
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.kill = () => { state.killed = true }
    child.stdin.on('data', chunk => {
      const msg = JSON.parse(String(chunk)); calls.push(msg)
      const responses = respond(msg, calls.length)
      for (const response of responses || []) queueMicrotask(() => child.stdout.write(JSON.stringify(response) + '\n'))
    })
    return child
  }
  return { calls, state, options: { ...fixture(t), spawnFn, timeoutMs: 100 } }
}
const success = models => ({ type: 'control_response', response: { subtype: 'success', request_id: 'models',
  response: { availableModels: models, rawModels: [{ apiKey: 'private-key', url: 'private-endpoint' }] } } })
const agent = { kind: 'workbuddy', executable: 'codebuddy' }

test('WorkBuddy metadata discovery denies callbacks, normalizes IDs and strips all private metadata', async t => {
  const p = probe(t, (msg, count) => count === 1 ? [
    { type: 'control_request', request_id: 'permission', request: { subtype: 'can_use_tool' } },
    success([{ modelId: 'native-a', name: 'Native A', apiKey: 'private-key' },
      { modelId: 'native-a' }, { modelId: '--flag' }, { modelId: 'custom-local:local-a' }]),
  ] : [])
  const result = await readNativeModels(agent, {}, p.options)
  assert.deepEqual(result.models.map(m => [m.id, m.modelSource]), [['native-a', 'native']])
  assert.equal(p.calls[0].request.subtype, 'get_available_models')
  assert.equal(p.calls[1].response.subtype, 'error')
  assert.equal(p.calls.length, 2)
  assert.ok(p.state.args.includes('--no-session-persistence'))
  assert.ok(p.state.args.includes('plan'))
  assert.equal(p.state.killed, true)
  assert.doesNotMatch(JSON.stringify(result), /private|apiKey|rawModels/)
})

test('WorkBuddy discovery bounds time and treats malformed control responses as failures', async t => {
  for (const respond of [() => [], () => [{ type: 'control_response', response: { request_id: 'models', subtype: 'success', response: {} } }]]) {
    const p = probe(t, respond)
    await assert.rejects(readNativeModels(agent, {}, { ...p.options, timeoutMs: 5 }), /LOCAL_MODEL_CATALOG_UNAVAILABLE/)
    assert.equal(p.state.killed, true)
  }
})

test('native and custom models merge without duplicate IDs; native failure keeps custom credentials local', async t => {
  const p = probe(t, () => [success([{ modelId: 'native-a' }, { modelId: 'local-a' }])])
  fs.mkdirSync(path.join(p.options.home, '.workbuddy'))
  fs.writeFileSync(path.join(p.options.home, '.workbuddy/models.json'), JSON.stringify([
    { id: 'local-a', apiKey: 'private-key', url: 'https://example.com/v1', supportsToolCall: true },
  ]))
  const result = await readWorkBuddyModels(agent, p.options, p.options)
  assert.deepEqual(result.models.map(m => [m.id, m.modelSource]), [['native-a', 'native'], ['local-a', 'custom']])
  const failed = probe(t, () => [])
  const fallback = await readWorkBuddyModels(agent, p.options, { ...failed.options, timeoutMs: 5 })
  assert.equal(fallback.warning, 'native-unavailable')
  assert.deepEqual(fallback.models.map(m => m.id), ['local-a'])
  assert.doesNotMatch(JSON.stringify(fallback), /private|https:/)
  await assert.rejects(readWorkBuddyModels(agent, failed.options, { ...failed.options, timeoutMs: 5 }), /LOCAL_MODEL_CATALOG_UNAVAILABLE/)
})

test('WorkBuddy preferences cache discovery, freeze ongoing tasks and route only verified native IDs', async t => {
  const native = fixture(t)
  let calls = 0
  const service = new AgentModelService({ storagePath: path.join(native.home, 'choices.json'), groupExists: id => id === 'g',
    discover: async () => { calls++; return { supported: true, models: ['native-a', 'native-b'].map(id => ({ id, name: id, efforts: [], modelSource: 'native' })) } } })
  await Promise.all([service.get({ kind: 'workbuddy' }), service.get({ kind: 'workbuddy', groupId: 'g' })])
  assert.equal(calls, 1)
  const choice = modelId => ({ kind: 'workbuddy', modelId, effort: '' })
  await service.set(choice('native-a'))
  const snapshot = service.capture('g', 'running')
  await service.set(choice('native-b'))
  const options = await service.resolve({ kind: 'workbuddy', groupId: 'g' }, snapshot)
  assert.equal(options.model, 'native-a')
  assert.equal(options.workBuddyNativeModel, true)
  assert.equal((await service.resolve({ kind: 'workbuddy', groupId: 'g' })).model, 'native-b')
  assert.deepEqual(workBuddyEnvironment({ ...native, modelId: options.model, nativeModel: options.workBuddyNativeModel }), { CODEBUDDY_MODEL: 'native-a' })
  assert.deepEqual(workBuddyCredentialState({ ...native, modelId: options.model, nativeModel: true }), { state: 'unknown', source: 'unverified' })
  await assert.rejects(service.set(choice('invented')), /LOCAL_MODEL_UNAVAILABLE/)
  for (const modelId of ['--flag', 'x\n--flag', 'custom-local:missing']) assert.throws(() => workBuddyEnvironment({ ...native, modelId, nativeModel: true }), /LOCAL_WORKBUDDY_MODEL_UNAVAILABLE/)
  assert.throws(() => workBuddyEnvironment({ ...native, modelId: 'missing' }), /LOCAL_WORKBUDDY_MODEL_UNAVAILABLE/)
  await service.set({ ...choice(''), groupId: 'g', inherit: false })
  assert.equal((await service.resolve({ kind: 'workbuddy', groupId: 'g' })).model, '')
})

test('WorkBuddy fresh and resumed executions pass native model IDs unchanged and keep native auth errors', async t => {
  const native = fixture(t)
  const cli = executable(native.home, 'wb-model-route', `
    console.log(JSON.stringify({type:'result',result:JSON.stringify(process.argv.slice(2)),session_id:'wb-session'}))
  `)
  for (const sessionRef of ['', 'saved-session']) {
    const result = await runAgent({ kind: 'workbuddy', executable: cli }, 'Synthetic test', native.home,
      { env: workBuddyEnvironment({ ...native, modelId: 'native-a', nativeModel: true }), sessionRef, timeoutMs: 5000 })
    const args = JSON.parse(result.text)
    assert.equal(args[args.indexOf('--model') + 1], 'native-a')
    if (sessionRef) assert.equal(args[args.indexOf('--resume') + 1], sessionRef)
  }
  assert.equal(failedAgentProcessError('Please sign in', { kind: 'workbuddy', model: 'native-a' }).code, 'LOCAL_AGENT_AUTH_REQUIRED')
  assert.equal(failedAgentProcessError('HTTP 401: Unauthorized', { kind: 'workbuddy', model: 'custom-local:local-a' }).code, 'LOCAL_WORKBUDDY_PROVIDER_AUTH')
})
