const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { CodexAccountService, normalizeRateLimits, readNativeQuota, isAccountQuotaExhausted, normalizeProxyUrl, profileEnvironment } = require('../../src/agents/codex-account-service.cjs')
const { childEnvironment } = require('../../src/agents/cli/cli-process-support.cjs')
const { registerCodexIpc } = require('../../src/shell/main-ipc.cjs')

const data = { plan: 'plus', buckets: [{ id: 'codex', name: '', plan: 'plus', windows: [{ remaining: 2, minutes: 10080, resetsAt: 1900000000000 }] }] }

test('source-specific model and effort reach account execution and quota fallback separately', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  const seen = []
  const resolved = []
  await service.run({ kind: 'codex' }, 'task', home, {
    resolveModel: async source => { resolved.push(source); return { model: source + '-model', reasoningEffort: source === 'account' ? 'high' : 'low' } },
  }, async (_agent, _prompt, _cwd, options) => {
    seen.push([options.model, options.reasoningEffort])
    if (seen.length === 1) { const error = new Error('usage'); error.diagnostic = 'usage_limit_reached'; throw error }
    return { text: 'done', sessionRef: 'relay-native-session' }
  })
  assert.deepEqual(resolved, ['account', 'relay'])
  assert.deepEqual(seen, [['account-model', 'high'], ['relay-model', 'low']])
})
function setup(t, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-account-test-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.mkdirSync(path.join(home, '.codex'))
  fs.mkdirSync(path.join(home, 'relay'))
  const config = 'model_provider = "custom"\n[model_providers.custom]\nenv_key = "CUSTOM_TOKEN"\n'
  fs.writeFileSync(path.join(home, 'relay', 'config.toml'), config)
  const env = { CODEX_HOME: path.join(home, 'relay'), CUSTOM_TOKEN: 'synthetic-relay-credential', OPENAI_API_KEY: 'synthetic-wrong-key', OPENAI_BASE_URL: 'https://wrong.example', PATH: process.env.PATH }
  const service = new CodexAccountService({ home, storagePath: path.join(home, 'app', 'usage.json'),
    getEnvironment: async () => env, getAgent: async () => ({ kind: 'codex', executable: 'codex' }), readQuota: async () => data, ...extra })
  // Execution tests should not query an external provider in finally.
  const stopRefresh = () => { service.refresh = async () => service.snapshot() }
  return { service, home, env, config, stopRefresh }
}

test('an explicit local relay continuation stays on relay without changing the global account preference', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  await service.setMode('account')
  const calls = []
  await service.run({ kind: 'codex' }, 'Full historical context and pending request', home, { codexSource: 'relay' }, async (_, prompt, cwd, options) => {
    calls.push(options.env.CODEX_HOME)
    assert.equal(options.sessionRef, '')
    assert.equal(prompt, 'Full historical context and pending request')
    return { text: 'Relay response', sessionRef: 'relay-new-thread' }
  })
  assert.deepEqual(calls, [path.join(home, 'relay')])
  assert.equal(service.mode, 'account')
  assert.equal(isAccountQuotaExhausted({ diagnostic: 'You’ve hit your usage limit.' }), true)
  assert.equal(isAccountQuotaExhausted({ code: 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED' }), true)
})

test('quota normalization preserves real zero, missing reset, and additional buckets without inventing windows', () => {
  const buckets = normalizeRateLimits({ rateLimitsByLimitId: {
    codex: { planType: 'plus', primary: null, secondary: { usedPercent: 100, windowDurationMins: 10080 } },
    model: { primary: { usedPercent: 25, windowDurationMins: 60, resetsAt: 1900000000 } },
  } })
  assert.equal(buckets[0].windows.length, 1)
  assert.deepEqual(buckets[0].windows[0], { remaining: 0, minutes: 10080, resetsAt: null })
  assert.equal(buckets[1].windows[0].remaining, 75)
  assert.throws(() => normalizeRateLimits({ rateLimits: { primary: { resetsAt: 1900000000 } } }))
})

test('native RPC initializes, verifies ChatGPT auth, and strips account metadata and raw fields', async () => {
  let killed = false
  const calls = []
  const spawnFn = () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough()
    child.kill = () => { killed = true }
    child.stdin.on('data', bytes => {
      const message = JSON.parse(String(bytes)); calls.push(message.method)
      if (!message.id) return
      const result = message.id === 1 ? {} : message.id === 2
        ? { account: { type: 'chatgpt', email: 'private@example.com', planType: 'plus', token: 'synthetic-secret' } }
        : { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1900000000 }, token: 'synthetic-secret' } }
      queueMicrotask(() => child.stdout.write(JSON.stringify({ id: message.id, result }) + '\n'))
    })
    return child
  }
  const value = await readNativeQuota({ kind: 'codex', executable: 'codex' }, { CODEX_HOME: os.tmpdir() }, { spawnFn })
  assert.deepEqual(calls, ['initialize', 'initialized', 'account/read', 'account/rateLimits/read'])
  assert.equal(value.buckets[0].windows[0].remaining, 80)
  assert.equal(killed, true)
  assert.doesNotMatch(JSON.stringify(value), /private|token|secret/)
})

test('native RPC times out and terminates an unresponsive process', async () => {
  let killed = false
  await assert.rejects(readNativeQuota({ kind: 'codex', executable: 'codex' }, { CODEX_HOME: os.tmpdir() }, {
    timeoutMs: 5, spawnFn: () => {
      const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.kill = () => { killed = true }; return c
    },
  }), /timeout/)
  assert.equal(killed, true)
})

test('refresh coalesces requests, throttles repeats, preserves stale data, and persists no credentials', async t => {
  let time = 100000
  let reads = 0
  let fail = false
  const { service } = setup(t, { now: () => time, readQuota: async () => { reads++; if (fail) throw new Error('timeout'); return data } })
  const first = service.refresh()
  assert.equal(first, service.refresh())
  await first; await service.refresh()
  assert.equal(reads, 1)
  time += 16000; fail = true
  const stale = await service.refresh()
  assert.equal(stale.status, 'stale'); assert.equal(stale.buckets[0].windows[0].remaining, 2)
  assert.equal(stale.updatedAt, 100000)
  assert.doesNotMatch(fs.readFileSync(service.storagePath, 'utf8'), /credential|TOKEN|CODEX_HOME|relay\/|relay\\/)
})

test('changed native login invalidates cached quota', async t => {
  const { service, home } = setup(t)
  await service.refresh()
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{"auth_mode":"chatgpt"}')
  assert.deepEqual((await service.get()).buckets, [])
})

test('account execution clears inherited API credentials and uses its own native config and state', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  const result = await service.run({ kind: 'codex' }, 'task', home, {}, async (_, prompt, cwd, options) => {
    assert.equal(options.env.CODEX_HOME, path.join(home, '.codex'))
    assert.equal(options.env.OPENAI_API_KEY, undefined); assert.equal(options.env.OPENAI_BASE_URL, undefined)
    assert.equal(options.env.CUSTOM_TOKEN, undefined)
    assert.ok(options.codexSqliteHome.startsWith(path.join(home, 'app')))
    return { text: 'done', sessionRef: 'native-session' }
  })
  assert.match(result.sessionRef, /^cwcx1\./)
})

test('explicit subscription exhaustion falls back once; native provider credential is forwarded only to relay', async t => {
  const { service, home, config, stopRefresh } = setup(t); stopRefresh()
  let count = 0
  const result = await service.run({ kind: 'codex' }, 'task', home, {}, async (agent, prompt, cwd, options) => {
    count++
    if (count === 1) throw Object.assign(new Error('failed'), { diagnostic: 'You have hit your usage limit. Try again later.' })
    const child = childEnvironment({ kind: 'codex', executable: 'codex' }, cwd, options, process.platform)
    assert.equal(child.CUSTOM_TOKEN, 'synthetic-relay-credential')
    assert.equal(options.env.CODEX_HOME, path.join(home, 'relay'))
    return { text: 'relay result', sessionRef: 'relay-native' }
  })
  assert.equal(count, 2); assert.equal(result.text, 'relay result')
  assert.equal(service.snapshot().activeSource, 'relay')
  assert.equal(fs.readFileSync(path.join(home, 'relay', 'config.toml'), 'utf8'), config)
})

for (const diagnostic of ['HTTP 429 Too Many Requests', 'rate_limit_exceeded', 'ETIMEDOUT', 'Login expired', 'insufficient_quota', 'tool output: quota exhausted', 'tool output: usage_limit_reached']) {
  test(`does not switch billing source for ${diagnostic}`, async t => {
    const { service, home, stopRefresh } = setup(t); stopRefresh()
    let count = 0
    await assert.rejects(service.run({ kind: 'codex' }, 'task', home, {}, async () => { count++; throw Object.assign(new Error('failed'), { diagnostic }) }))
    assert.equal(count, 1); assert.equal(isAccountQuotaExhausted({ diagnostic }), false)
  })
}

test('turn-start progress does not prevent fallback before any tool or answer', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  let calls = 0
  await service.run({ kind: 'codex' }, 'task', home, { onProgress() {} }, async (_, prompt, cwd, options) => {
    calls++
    if (calls === 1) { options.onProgress({ id: 'turn', title: 'process', status: 'in_progress' }); throw Object.assign(new Error('failed'), { diagnostic: "You've hit your usage limit." }) }
    return { text: 'ok' }
  })
  assert.equal(calls, 2)
})

test('native custom credential keys are redacted from diagnostics', () => {
  const { redactChildSecrets } = require('../../src/agents/cli/cli-runtime-event-sanitizer.cjs')
  assert.equal(redactChildSecrets('Error: synthetic-private-value', { CUSTOM_KEY: 'synthetic-private-value' }), 'Error: [redacted]')
})

test('exhaustion after a tool starts stops without replay and selects relay for the next task', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  let count = 0
  await assert.rejects(service.run({ kind: 'codex' }, 'task', home, {}, async (_, prompt, cwd, options) => {
    count++; options.onEvent({ type: 'tool_start' })
    throw Object.assign(new Error('failed'), { diagnostic: 'usage_limit_reached' })
  }), { code: 'LOCAL_CODEX_QUOTA_CONTINUE' })
  assert.equal(count, 1); assert.equal(service.snapshot().activeSource, 'relay')
})

test('sessions resume only within the same source and rebuild context when changing sources', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  const first = await service.run({ kind: 'codex' }, 'first', home, {}, async () => ({ text: 'ok', sessionRef: 'original' }))
  await service.run({ kind: 'codex' }, 'second', home, { sessionRef: first.sessionRef }, async (_, p, d, options) => {
    assert.equal(options.sessionRef, 'original'); return { text: 'ok', sessionRef: 'original' }
  })
  await service.setMode('relay')
  await service.run({ kind: 'codex' }, 'continuation only', home, { sessionRef: first.sessionRef, onSessionInvalidated: async () => ({ prompt: 'full conversation context' }) }, async (_, prompt, d, options) => {
    assert.equal(prompt, 'full conversation context'); assert.equal(options.sessionRef, ''); return { text: 'ok' }
  })
})

test('account-only mode never uses relay and invalid modes are rejected', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  await service.setMode('account')
  let count = 0
  await assert.rejects(service.run({ kind: 'codex' }, 'task', home, {}, async () => { count++; throw Object.assign(new Error('failed'), { diagnostic: 'usage_limit_reached' }) }))
  assert.equal(count, 1)
  await assert.rejects(service.setMode({ mode: 'relay', env: { CUSTOM_TOKEN: 'injected' } }), /MODE_INVALID/)
})

test('IPC exposes only narrow trusted operations and validates mode before reaching service', async () => {
  const handlers = new Map(); let called = false
  registerCodexIpc({ registerTrustedHandle: (name, fn) => handlers.set(name, fn), getCodexAccounts: () => ({ setMode: async () => { called = true } }) })
  assert.deepEqual([...handlers.keys()], ['local-codex:get', 'local-codex:refresh', 'local-codex:select-relay', 'local-codex:set-mode', 'local-codex:set-proxy'])
  await assert.rejects(handlers.get('local-codex:set-mode')({ env: process.env }), /MODE_INVALID/)
  assert.equal(called, false)
  await assert.rejects(handlers.get('local-codex:select-relay')({ directory: 'untrusted' }), /PROFILE_INVALID/)
  await assert.rejects(handlers.get('local-codex:set-proxy')({ env: process.env }), /PROXY_INVALID/)
})

test('proxy accepts only credential-free local HTTP addresses and preserves native account configuration', () => {
  assert.equal(normalizeProxyUrl('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890')
  for (const value of ['https://127.0.0.1:7890', 'http://remote.example:7890', 'http://user:secret@localhost:7890', 'http://localhost/path', 'http://localhost?q=x', {}]) assert.throws(() => normalizeProxyUrl(value), /PROXY_INVALID/)
  const env = { PATH: 'native', HTTPS_PROXY: 'http://old:123', NO_PROXY: 'example.test' }
  const actual = profileEnvironment({ directory: '/native', source: 'account' }, env, 'http://localhost:7890')
  assert.equal(actual.CODEX_HOME, '/native')
  assert.equal(actual.HTTPS_PROXY, 'http://localhost:7890')
  assert.match(actual.NO_PROXY, /example.test.*localhost/)
  assert.equal(env.HTTPS_PROXY, 'http://old:123')
})

test('local proxy persists and reaches execution without granting workspace write permission', async t => {
  const { service, home, stopRefresh } = setup(t); stopRefresh()
  await service.setMode('account')
  await service.setProxy('http://127.0.0.1:7890')
  assert.equal(JSON.parse(fs.readFileSync(service.storagePath)).proxyUrl, 'http://127.0.0.1:7890')
  await service.run({ kind: 'codex' }, 'task', home, { sandbox: 'read-only' }, async (_, p, d, options) => {
    assert.equal(options.env.HTTPS_PROXY, 'http://127.0.0.1:7890')
    assert.equal(options.sandbox, 'read-only')
    await assert.rejects(service.setProxy(''), /PROXY_BUSY/)
    return { text: 'ok' }
  })
  await service.setProxy('')
  assert.equal(service.snapshot().proxyUrl, '')
})
