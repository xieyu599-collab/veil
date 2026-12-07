const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { childEnvironment } = require('./cli/cli-process-support.cjs')
const { prepareCommand } = require('./cli/cli-discovery.cjs')
const { agentRuntimeError } = require('./agent-runtime-contract.cjs')
const { CodexRelayProfile } = require('./codex-relay-profile.cjs')

const MODES = new Set(['auto', 'account', 'relay'])
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24)
const safeWord = value => typeof value === 'string' && /^[A-Za-z0-9._ -]{1,80}$/.test(value) ? value : ''

function boundedJson(filename) {
  try { if (fs.statSync(filename).size <= 256 * 1024) return JSON.parse(fs.readFileSync(filename, 'utf8')) } catch { /* optional local state */ }
  return null
}

// Read only the native profile's provider and credential reference. No provider
// URL, model override, or credential value is stored in co-worker preferences.
function nativeProfile(directory, source) {
  let text = ''
  try { if (fs.statSync(path.join(directory, 'config.toml')).size < 256 * 1024) text = fs.readFileSync(path.join(directory, 'config.toml'), 'utf8') } catch { /* native defaults */ }
  let section = ''
  let provider = ''
  const keys = new Map()
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/)
    if (header) { section = header[1]; continue }
    const pair = line.match(/^\s*(model_provider|env_key)\s*=\s*["']([A-Za-z_][A-Za-z0-9_-]{0,79})["']\s*(?:#.*)?$/)
    if (!pair) continue
    if (!section && pair[1] === 'model_provider') provider = pair[2]
    if (pair[1] === 'env_key') keys.set(section.replace(/"/g, ''), pair[2])
  }
  const credentialKey = keys.get(`model_providers.${provider}`) || ''
  return { directory, source, provider, credentialKey,
    binding: hash(`${source}:${path.resolve(directory)}:${provider}`) }
}

function discoverProfiles(home, env) {
  const standard = path.join(home, '.codex')
  const inherited = path.resolve(env.CODEX_HOME || standard)
  const current = nativeProfile(inherited, 'account')
  const account = current.provider && current.provider !== 'openai'
    ? nativeProfile(standard, 'account') : current
  const relay = current.provider && current.provider !== 'openai'
    ? { ...current, source: 'relay', binding: hash(`relay:${inherited}:${current.provider}`) } : null
  // An account profile must use the native OpenAI provider.
  return { account: !account.provider || account.provider === 'openai' ? account : null, relay }
}

function normalizeProxyUrl(value) {
  if (value === '') return ''
  if (typeof value !== 'string' || value.length > 256) throw new Error('LOCAL_CODEX_PROXY_INVALID')
  let url
  try { url = new URL(value) } catch { throw new Error('LOCAL_CODEX_PROXY_INVALID') }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('LOCAL_CODEX_PROXY_INVALID')
  return url.origin
}

function profileEnvironment(profile, env, proxyUrl = '') {
  const result = { CODEX_HOME: profile.directory }
  if (profile.source === 'relay' && profile.credentialKey && typeof env[profile.credentialKey] === 'string') {
    result[profile.credentialKey] = env[profile.credentialKey]
  }
  for (const key of ['PATH', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (typeof env[key] === 'string') result[key] = env[key]
  }
  if (proxyUrl) {
    const proxy = normalizeProxyUrl(proxyUrl)
    for (const key of Object.keys(result)) if (/^(?:http|https|all|no)_proxy$/i.test(key)) delete result[key]
    result.HTTP_PROXY = proxy; result.HTTPS_PROXY = proxy
    result.NO_PROXY = [env.NO_PROXY || env.no_proxy || '', 'localhost', '127.0.0.1', '::1'].filter(Boolean).join(',')
  }
  return result
}

function normalizeRateLimits(value) {
  const map = value?.rateLimitsByLimitId
  const entries = map && typeof map === 'object' && !Array.isArray(map) ? Object.entries(map) : []
  if (!entries.length && value?.rateLimits) entries.push(['codex', value.rateLimits])
  const buckets = entries.slice(0, 16).flatMap(([id, bucket]) => {
    if (!bucket || typeof bucket !== 'object') return []
    const windows = ['primary', 'secondary'].flatMap(key => {
      const w = bucket[key]
      if (!w || !Number.isFinite(w.usedPercent)) return []
      return [{ remaining: Math.max(0, Math.min(100, 100 - w.usedPercent)),
        minutes: Number.isSafeInteger(w.windowDurationMins) && w.windowDurationMins > 0 ? w.windowDurationMins : null,
        resetsAt: Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt * 1000 : null }]
    })
    if (!windows.length) return []
    return [{ id: safeWord(id) || 'codex', name: safeWord(bucket.limitName), plan: safeWord(bucket.planType), windows }]
  })
  if (!buckets.length) throw new Error('quota-unavailable')
  return buckets
}

// Short-lived native RPC client. It never starts a model turn, returns raw
// account objects, exposes diagnostics, or retains native login tokens.
function readNativeQuota(agent, env, options = {}) {
  return new Promise((resolve, reject) => {
    const stateArgs = options.sqliteHome ? ['-c', `sqlite_home=${JSON.stringify(options.sqliteHome.replaceAll('\\', '/'))}`] : []
    const prepared = prepareCommand(agent.executable, [...stateArgs, 'app-server'])
    let child
    let settled = false
    let buffer = ''
    let bytes = 0
    let plan = ''
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child?.stdin?.end()
      child?.kill()
      if (error) reject(new Error(error)); else resolve(value)
    }
    const timer = setTimeout(() => finish('timeout'), options.timeoutMs || 20000)
    const send = value => child.stdin.write(`${JSON.stringify(value)}\n`)
    try {
      child = (options.spawnFn || spawn)(prepared.command, prepared.args, {
        cwd: env.CODEX_HOME,
        env: childEnvironment(agent, env.CODEX_HOME, { env }, process.platform),
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
      })
      child.on('error', () => finish('unavailable'))
      child.on('close', () => finish('unavailable'))
      child.stdin.on('error', () => finish('unavailable'))
      child.stderr.on('data', () => {})
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 2 * 1024 * 1024) return finish('invalid-response')
        buffer += chunk.toString('utf8')
        let end
        while (!settled && (end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
          let message
          try { message = JSON.parse(line) } catch { continue }
          if (message.error) {
            const detail = String(message.error.message || '')
            return finish(/log.?in|auth|sign.?in/i.test(detail) ? 'sign-in' : 'quota-unavailable')
          }
          if (message.id === 1) {
            send({ method: 'initialized', params: {} })
            send({ id: 2, method: 'account/read', params: { refreshToken: false } })
          } else if (message.id === 2) {
            if (message.result?.account?.type !== 'chatgpt') return finish('sign-in')
            plan = safeWord(message.result.account.planType)
            send({ id: 3, method: 'account/rateLimits/read', params: {} })
          } else if (message.id === 3) {
            try { finish(null, { plan, buckets: normalizeRateLimits(message.result) }) }
            catch { finish('quota-unavailable') }
          }
        }
      })
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'co_worker', version: '1.0.9' }, capabilities: {} } })
    } catch { finish('unavailable') }
  })
}

function isAccountQuotaExhausted(error) {
  // A generic 429 or rate_limit_exceeded also means temporary request pressure.
  // Only native subscription exhaustion diagnostics permit a paid fallback.
  return error?.code === 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED'
    || require('../runs/failure-signals.cjs').isAccountUsageLimit(error?.diagnostic)
}

class CodexAccountService extends EventEmitter {
  constructor(options) {
    super()
    this.home = options.home
    this.storagePath = options.storagePath
    this.getEnvironment = options.getEnvironment
    this.getAgent = options.getAgent
    this.relayProfiles = options.relayProfiles || new CodexRelayProfile({ home: options.home, storagePath: path.join(path.dirname(options.storagePath), 'codex-relay.json') })
    this.isSessionRunning = options.isSessionRunning || (() => false)
    this.readQuota = options.readQuota || readNativeQuota
    this.now = options.now || Date.now
    const saved = boundedJson(this.storagePath)
    this.mode = MODES.has(saved?.mode) ? saved.mode : 'auto'
    try { this.proxyUrl = normalizeProxyUrl(saved?.proxyUrl || '') } catch { this.proxyUrl = '' }
    this.cached = saved?.cached || null
    this.status = this.cached ? 'stale' : 'idle'
    this.error = ''
    this.lastAttempt = 0
    this.active = ''
    this.exhaustedUntil = 0
    this.inFlight = null
    this.running = 0
    this.sources = { account: null, relay: null }
  }

  async discover() {
    const env = await this.getEnvironment()
    this.sources = discoverProfiles(this.home, env)
    const selected = this.relayProfiles.configured()
    if (fs.existsSync(this.relayProfiles.storagePath)) this.sources.relay = null
    if (selected) {
      const profile = nativeProfile(selected.directory, 'relay')
      this.sources.relay = profile.provider && profile.provider !== 'openai' ? profile : null
    }
    const account = this.sources.account
    let stamp = ''
    try { const s = fs.statSync(path.join(account.directory, 'auth.json')); stamp = `${s.mtimeMs}:${s.size}` } catch { /* native keyring may manage login */ }
    const identity = hash(`${account?.binding || ''}:${stamp}`)
    if (this.identity && this.identity !== identity) this.exhaustedUntil = 0
    this.identity = identity
    if (this.cached?.identity !== this.identity) this.cached = null
    return env
  }

  snapshot() {
    const cached = this.cached?.identity === this.identity ? this.cached : null
    const next = this.mode === 'relay' || (this.mode === 'auto' && this.exhaustedUntil > this.now() && this.sources.relay) ? 'relay' : 'account'
    return { mode: this.mode, proxyUrl: this.proxyUrl, activeSource: this.running ? this.active || next : next,
      running: this.running > 0, accountAvailable: Boolean(this.sources.account), relayAvailable: Boolean(this.sources.relay),
      status: this.status, error: this.error,
      plan: cached?.plan || '', updatedAt: cached?.at || null, buckets: cached?.buckets || [] }
  }

  publish() { const value = this.snapshot(); this.emit('changed', value); return value }
  save() {
    fs.mkdirSync(path.dirname(this.storagePath), { recursive: true })
    const temp = `${this.storagePath}.tmp`
    fs.writeFileSync(temp, JSON.stringify({ mode: this.mode, proxyUrl: this.proxyUrl, cached: this.cached }), { mode: 0o600 })
    fs.renameSync(temp, this.storagePath)
  }
  async get() { await this.discover(); return this.snapshot() }
  async setMode(mode) {
    if (!MODES.has(mode)) throw new Error('LOCAL_CODEX_MODE_INVALID')
    if (this.running || this.isSessionRunning()) throw new Error('LOCAL_CODEX_MODE_BUSY')
    await this.discover()
    if (mode === 'relay' && !this.sources.relay) throw new Error('LOCAL_CODEX_RELAY_UNAVAILABLE')
    this.mode = mode
    this.save()
    return this.publish()
  }
  async setRelayDirectory(directory) {
    if (this.running || this.isSessionRunning()) throw new Error('LOCAL_CODEX_MODE_BUSY')
    await this.relayProfiles.select(directory)
    await this.discover()
    return this.publish()
  }
  async environment(profile, env) {
    const resolved = profile.source === 'relay' ? await this.relayProfiles.environment(profile, env) : env
    return profileEnvironment(profile, resolved, this.proxyUrl)
  }
  async agentFor(profile, agent) {
    if (profile.source !== 'relay' || !this.relayProfiles.configured()) return agent
    const runtime = await this.relayProfiles.runtime(profile.directory)
    return { ...agent, executable: runtime.executable, version: runtime.version, appServerAvailable: true }
  }
  async sessionRuntimes() {
    if (this.mode !== 'relay') return null
    return this.relaySessionRuntimes()
  }
  async relaySessionRuntimes() {
    await this.discover()
    const profile = this.sources.relay
    if (!profile) throw new Error('LOCAL_CODEX_RELAY_UNAVAILABLE')
    const runtime = await this.relayProfiles.runtime(profile.directory)
    return [{ ...runtime, profileDirectory: profile.directory, provider: profile.provider, credentialKey: profile.credentialKey,
      sqliteHome: this.sqliteHome(profile, 'history'), runtimeSqliteHome: this.sqliteHome(profile, 'shared-thread') }]
  }
  async setProxy(value) {
    const proxyUrl = normalizeProxyUrl(value)
    if (this.running) throw new Error('LOCAL_CODEX_PROXY_BUSY')
    const previous = this.proxyUrl
    this.proxyUrl = proxyUrl
    try { this.save() } catch (error) { this.proxyUrl = previous; throw error }
    this.lastAttempt = 0
    this.status = this.cached ? 'stale' : 'idle'
    return this.publish()
  }
  refresh() {
    if (this.inFlight) return this.inFlight
    if (this.lastAttempt && this.now() - this.lastAttempt < 15000) return this.get()
    this.inFlight = this.fetch().finally(() => { this.inFlight = null })
    return this.inFlight
  }
  async fetch() {
    this.lastAttempt = this.now()
    this.status = 'loading'; this.error = ''; this.publish()
    try {
      const env = await this.discover()
      const profile = this.sources.account
      const identity = this.identity
      const agent = await this.getAgent()
      if (!profile || !agent) throw new Error('unavailable')
      const data = await this.readQuota(agent, profileEnvironment(profile, env, this.proxyUrl), { sqliteHome: this.sqliteHome(profile) })
      await this.discover()
      if (identity !== this.identity) throw new Error('account-changed')
      this.cached = { identity, plan: data.plan, buckets: data.buckets, at: this.now() }
      this.status = 'ready'; this.error = ''; this.save()
    } catch (error) {
      this.status = this.cached ? 'stale' : 'error'
      this.error = ['timeout', 'sign-in', 'account-changed'].includes(error.message) ? error.message : 'unavailable'
    }
    return this.publish()
  }

  sqliteHome(profile, purpose = 'runtime') {
    const root = path.join(path.dirname(this.storagePath), 'codex-runtime', profile.binding)
    // Catalog discovery can run alongside quota refresh and conversation startup.
    // Its metadata-only app-server must not race their native SQLite backfill.
    const directory = purpose !== 'runtime' ? path.join(root, purpose === 'models' ? 'model-catalog' : purpose) : root
    fs.mkdirSync(directory, { recursive: true })
    return directory
  }

  async run(agent, prompt, workdir, options, runner) {
    const env = await this.discover()
    const sources = { ...this.sources }
    const mode = options.codexSource === 'relay' ? 'relay' : this.mode
    let source = mode === 'relay' || (mode === 'auto' && this.exhaustedUntil > this.now() && this.sources.relay) ? 'relay' : 'account'
    let sessionRef = String(options.sessionRef || '')
    let currentPrompt = prompt
    const decode = ref => {
      const match = ref.match(/^cwcx1\.([a-f0-9]{24})\.([A-Za-z0-9_-]{1,180})$/)
      return match ? { binding: match[1], ref: Buffer.from(match[2], 'base64url').toString('utf8') } : null
    }
    const execute = async () => {
      const profile = sources[source]
      if (!profile) throw new Error(source === 'relay' ? 'LOCAL_CODEX_RELAY_UNAVAILABLE' : 'LOCAL_CODEX_ACCOUNT_UNAVAILABLE')
      const bound = decode(sessionRef)
      if (sessionRef && bound?.binding !== profile.binding) {
        const recovery = await options.onSessionInvalidated?.({ kind: 'codex', sessionRef, transport: 'legacy' })
        if (!recovery?.prompt) throw agentRuntimeError('LOCAL_CODEX_SOURCE_CHANGED')
        currentPrompt = recovery.prompt
        sessionRef = ''
      }
      const encode = ref => ref ? `cwcx1.${profile.binding}.${Buffer.from(ref).toString('base64url')}` : ''
      this.active = source; this.publish()
      options.onEvent?.({ id: `codex-source-${source}`, type: 'status', status: 'completed', title: `codex_source_${source}` })
      const result = await runner(await this.agentFor(profile, agent), currentPrompt, workdir, {
        ...options,
        ...(await options.resolveModel?.(source) || {}),
        env: await this.environment(profile, env),
        codexCredentialKey: source === 'relay' ? profile.credentialKey : '',
        codexSqliteHome: this.sqliteHome(profile),
        codexPaginatedHistory: source === 'relay' && Boolean(this.relayProfiles.configured()),
        sessionRef: bound?.binding === profile.binding ? bound.ref : '',
        onSessionRef: (ref, meta) => { sessionRef = encode(ref); return options.onSessionRef?.(sessionRef, meta) },
        onEvent: event => {
          if (['tool_start', 'tool_update', 'tool_result_summary', 'answer_delta'].includes(event?.type)) progressed = true
          return options.onEvent?.(event)
        },
      })
      return { ...result, sessionRef: encode(result.sessionRef) }
    }
    let progressed = false
    this.running++; this.publish()
    try {
      try { return await execute() }
      catch (error) {
        if (source !== 'account' || mode !== 'auto' || options.signal?.aborted || !sources.relay || !isAccountQuotaExhausted(error)) throw error
        const resets = (this.cached?.buckets || []).flatMap(b => b.windows).filter(w => w.remaining === 0 && w.resetsAt > this.now()).map(w => w.resetsAt)
        this.exhaustedUntil = resets.length ? Math.max(...resets) : this.now() + 180000
        if (progressed) throw agentRuntimeError('LOCAL_CODEX_QUOTA_CONTINUE')
        source = 'relay'
        options.onEvent?.({ id: 'codex-quota-fallback', type: 'warning', status: 'completed', title: 'codex_quota_fallback' })
        // No tools or answer were emitted, so this input can be submitted once
        // to the fallback without replaying any completed side effects.
        return await execute()
      }
    } finally {
      this.running--; this.publish()
      void this.refresh()
    }
  }
}

module.exports = { CodexAccountService, discoverProfiles, nativeProfile, isAccountQuotaExhausted, normalizeRateLimits, normalizeProxyUrl, profileEnvironment, readNativeQuota }
