const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { HermesLocalRuntime, readProfile } = require('../../src/agents/hermes-local-runtime.cjs')
const { AgentModelService } = require('../../src/agents/agent-model-service.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture, deferred } = require('../support/local-workspace-test-helpers.cjs')

function local(t, overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-local-profile-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.writeFileSync(path.join(home, 'config.yaml'), 'model:\n  provider: custom\n  default: qwen3.5:4b\n  base_url: http://127.0.0.1:11434/v1\n  context_length: 64000\nterminal:\n  backend: local\n')
  const calls = [], starts = []
  const runtime = new HermesLocalRuntime({ profileHome: home,
    request: async (url, options) => { calls.push({ url, options }); return url.endsWith('/api/tags')
      ? { models: [{ name: 'qwen3.5:4b' }] } : { models: [] } }, start: async () => { starts.push(true) }, ...overrides })
  return { home, runtime, calls, starts }
}

test('construction and metadata never start Ollama or load weights; only local endpoints are accepted', async t => {
  const f = local(t)
  assert.equal(f.calls.length, 0)
  assert.equal((await f.runtime.catalog()).nativeModel, 'qwen3.5:4b')
  assert.deepEqual(f.calls.map(row => new URL(row.url).pathname), ['/api/tags'])
  assert.equal(f.starts.length, 0)
  const file = path.join(f.home, 'config.yaml')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('127.0.0.1', 'example.com'))
  assert.throws(() => readProfile(f.home), /LOCAL_HERMES_PROFILE_UNAVAILABLE/)
})

test('warmup coalesces, uses an empty generation and preserves profile/environment boundaries', async t => {
  const f = local(t), gate = deferred()
  const request = f.runtime.request
  f.runtime.request = async (url, options) => { const result = await request(url, options); if (url.endsWith('/api/generate')) await gate.promise; return result }
  const first = f.runtime.warm(), second = f.runtime.warm()
  assert.equal(first, second)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.runtime.status.get('qwen3.5:4b'), 'loading')
  gate.resolve(); await first
  const generate = f.calls.filter(row => row.url.endsWith('/api/generate'))
  assert.equal(generate.length, 1)
  assert.equal(generate[0].options.body.model, 'qwen3.5:4b')
  assert.equal(generate[0].options.body.prompt, undefined)
  const progress = []
  const env = await f.runtime.prepare({ onProgress: value => progress.push(value) })
  assert.equal(env.HERMES_HOME, f.home)
  assert.equal(env.OPENAI_BASE_URL, 'http://127.0.0.1:11434/v1')
  assert.equal(env.OPENAI_API_KEY, 'ollama')
  assert.equal(progress.at(-1).status, 'completed')
})

test('a stopped caller exits promptly without cancelling another caller warming the same model', async t => {
  const gate = deferred(), f = local(t), controller = new AbortController()
  f.runtime.request = async url => { if (url.endsWith('/api/generate')) await gate.promise; return { models: [] } }
  const prepare = f.runtime.prepare({ signal: controller.signal })
  const shared = f.runtime.warm()
  controller.abort(new Error('stopped'))
  await assert.rejects(prepare, /stopped/)
  gate.resolve(); await shared
  assert.equal(f.runtime.status.get('qwen3.5:4b'), 'ready')
})

test('server startup is shared and model failure never falls back to online', async t => {
  let ready = false, starts = 0
  const f = local(t, { start: async () => { starts++; ready = true }, request: async url => {
    if (!ready || url.endsWith('/api/generate')) throw new Error('offline')
    return { models: [] }
  } })
  await assert.rejects(f.runtime.prepare(), /LOCAL_HERMES_MODEL_UNAVAILABLE/)
  assert.equal(starts, 1)
  assert.equal(f.runtime.status.get('qwen3.5:4b'), 'error')
})

test('Hermes mode/model choices persist independently and active tasks freeze their original profile', async t => {
  const f = local(t)
  const config = { storagePath: path.join(f.home, 'preferences.json'), groupExists: id => ['g1', 'g2'].includes(id),
    discover: async query => ({ supported: true, models: [{ id: query.source === 'local' ? 'qwen3.5:4b' : 'deepseek-flash', efforts: [], default: true }] }) }
  const service = new AgentModelService(config)
  await service.set({ kind: 'hermes', groupId: 'g1', modelId: 'deepseek-flash', effort: '' })
  const frozen = service.capture('g1', 'run-1')
  await service.set({ kind: 'hermes', groupId: 'g1', mode: 'local' })
  assert.equal(service.hermesMode('g1'), 'local')
  assert.equal(service.hermesMode('g2'), 'online')
  assert.equal(service.hermesMode('g1', frozen), 'online')
  assert.equal((await service.resolve({ kind: 'hermes', groupId: 'g1' }, frozen)).model, 'deepseek-flash')
  assert.equal((await service.resolve({ kind: 'hermes', groupId: 'g1' })).modelDefault, 'qwen3.5:4b')
  await service.set({ kind: 'hermes', groupId: 'g1', modelId: 'qwen3.5:4b', effort: '' })
  const reopened = new AgentModelService(config)
  assert.equal((await reopened.get({ kind: 'hermes', groupId: 'g1' })).source, 'local')
  await reopened.set({ kind: 'hermes', groupId: 'g1', mode: 'online' })
  assert.equal((await reopened.get({ kind: 'hermes', groupId: 'g1' })).modelId, 'deepseek-flash')
  await assert.rejects(service.set({ kind: 'codex', groupId: 'g1', mode: 'local' }), /INVALID/)
  await assert.rejects(service.set({ kind: 'hermes', groupId: 'g1', mode: 'local', env: {} }), /INVALID/)
})

test('native sessions and ACP processes stay isolated when the same conversation switches Hermes profiles', async t => {
  const { directory, calls, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  let mode = 'online'
  options.sessionKind = (_id, kind) => kind === 'hermes' && mode === 'local' ? 'hermes-local' : kind
  options.runAgent = async (_agent, _prompt, _cwd, runOptions) => {
    calls.push(runOptions)
    const ref = runOptions.sessionRef || `${mode}-session`
    runOptions.onSessionRef(ref, { transport: 'acp' })
    return { text: 'reply', sessionRef: ref, outcome: 'completed' }
  }
  const workspace = new LocalWorkspace(options)
  await workspace.refreshAgents()
  const group = workspace.createGroup({ name: 'local test', conversationType: 'direct', directAgentKind: 'hermes', agentKinds: ['hermes'], workdir: directory })
  for (const next of ['online', 'local', 'online', 'local']) {
    mode = next
    await workspace.sendMessage({ groupId: group.id, text: 'test' })
  }
  assert.deepEqual(calls.map(row => row.sessionRef), ['', '', 'online-session', 'local-session'])
  assert.notEqual(calls[0].acpPersistenceKey, calls[1].acpPersistenceKey)
  assert.equal(calls[0].acpPersistenceKey, calls[2].acpPersistenceKey)
  const reopened = new LocalWorkspace(options)
  assert.equal(reopened.sessionState(group, 'hermes').sessionRef, 'local-session')
  mode = 'online'
  assert.equal(reopened.sessionState(group, 'hermes').sessionRef, 'online-session')
  reopened.clearSessionState(group.id)
  assert.equal(Object.keys(reopened.state.sessions).length, 0)
})
