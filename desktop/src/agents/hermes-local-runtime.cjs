const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { MODEL_ID } = require('./native-model-catalog.cjs')

// Only the existing, trusted local profile is addressable. Renderer input can
// select a mode/model, never a home directory, executable, URL or environment.
function readProfile(home) {
  const file = path.join(home, 'config.yaml')
  if (!fs.existsSync(file) || fs.statSync(file).size > 1024 * 1024) throw new Error('LOCAL_HERMES_PROFILE_UNAVAILABLE')
  const section = fs.readFileSync(file, 'utf8').match(/^model:\s*\r?\n((?:[ \t]+[^\n]*\n?|\r?\n)*)/m)?.[1] || ''
  const scalar = key => {
    const value = section.match(new RegExp(`^ +${key}: *([^\\r\\n]+)`, 'm'))?.[1]?.trim() || ''
    if (value.startsWith('"')) { try { return JSON.parse(value) } catch { return '' } }
    if (value.startsWith("'")) return value.replace(/^'|'$/g, '').replaceAll("''", "'")
    return value.replace(/\s+#.*$/, '').trim()
  }
  const model = scalar('default'), provider = scalar('provider')
  let url
  try { url = new URL(scalar('base_url')) } catch { throw new Error('LOCAL_HERMES_PROFILE_UNAVAILABLE') }
  if (provider !== 'custom' || !MODEL_ID.test(model) || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) throw new Error('LOCAL_HERMES_PROFILE_UNAVAILABLE')
  return { home, model, baseUrl: url.href.replace(/\/$/, ''), origin: url.origin,
    contextLength: Math.min(65536, Math.max(4096, Number(scalar('context_length')) || 64000)) }
}

// node:http intentionally bypasses inherited system/relay proxies for loopback.
function localJson(url, { body, timeout = 2500 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null
    const request = http.request(url, { method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} }, response => {
      let data = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { data += chunk; if (data.length > 2 * 1024 * 1024) request.destroy(new Error('LOCAL_HERMES_MODEL_UNAVAILABLE')) })
      response.on('error', reject)
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw new Error('LOCAL_HERMES_MODEL_UNAVAILABLE')
          resolve(JSON.parse(data))
        } catch { reject(new Error('LOCAL_HERMES_MODEL_UNAVAILABLE')) }
      })
    })
    const timer = setTimeout(() => request.destroy(new Error('LOCAL_HERMES_MODEL_UNAVAILABLE')), timeout)
    request.on('close', () => clearTimeout(timer))
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

class HermesLocalRuntime {
  constructor({ profileHome = path.join(process.env.LOCALAPPDATA || '', 'hermes', 'profiles', 'rain'),
    launcher = 'E:\\Ollama\\Start-Rain.ps1', request = localJson, start } = {}) {
    Object.assign(this, { profileHome, launcher, request })
    this.start = start || (() => promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-ServerOnly'],
      { windowsHide: true, timeout: 40000, maxBuffer: 65536 }))
    this.pending = new Map(); this.status = new Map(); this.starting = null
  }
  profile() { return readProfile(this.profileHome) }
  async catalog() {
    const profile = this.profile()
    let names = [profile.model]
    try {
      const tags = await this.request(`${profile.origin}/api/tags`)
      names = (tags.models || []).map(row => row.name).filter(name => MODEL_ID.test(name))
    } catch { /* Metadata never starts Ollama or loads model weights. */ }
    return { supported: true, models: [...new Set(names)].map(id => ({ id, name: id, efforts: [], default: id === profile.model })),
      nativeModel: profile.model, runtimeStatus: this.status.get(profile.model) || 'idle', runtimeStates: Object.fromEntries(this.status) }
  }
  async ensureServer(profile) {
    try { await this.request(`${profile.origin}/api/version`); return } catch { /* start once on demand */ }
    if (!this.starting) this.starting = Promise.resolve().then(() => this.start()).finally(() => { this.starting = null })
    await this.starting
    await this.request(`${profile.origin}/api/version`)
  }
  warm(model = '') {
    const profile = this.profile(), selected = String(model || profile.model).replace(/^custom:/, '')
    if (!MODEL_ID.test(selected)) return Promise.reject(new Error('LOCAL_HERMES_MODEL_UNAVAILABLE'))
    const key = `${profile.origin}/${selected}`
    if (this.pending.has(key)) return this.pending.get(key)
    this.status.set(selected, 'loading')
    const pending = (async () => {
      await this.ensureServer(profile)
      const loaded = await this.request(`${profile.origin}/api/ps`)
      if (!(loaded.models || []).some(row => row.name === selected || row.model === selected)) {
        // An empty generate request loads weights without an inference turn.
        await this.request(`${profile.origin}/api/generate`, { timeout: 180000,
          body: { model: selected, stream: false, keep_alive: '10m', options: { num_ctx: profile.contextLength } } })
      }
      this.status.set(selected, 'ready')
    })().catch(() => { this.status.set(selected, 'error'); throw new Error('LOCAL_HERMES_MODEL_UNAVAILABLE') })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, pending)
    return pending
  }
  async prepare({ model = '', signal, onProgress, onEvent, onActivity } = {}) {
    if (signal?.aborted) throw signal.reason || new Error('LOCAL_AGENT_ABORTED')
    const profile = this.profile(), selected = String(model || profile.model).replace(/^custom:/, '')
    const progress = () => {
      onActivity?.()
      onProgress?.({ id: 'hermes-local-model', title: '正在准备本地模型', status: 'in_progress' })
    }
    onEvent?.({ type: 'status', status: 'running', title: '正在准备本地模型', detail: selected })
    progress()
    const timer = setInterval(progress, 3000)
    let aborted
    try {
      await Promise.race([this.warm(selected), new Promise((_, reject) => {
        aborted = () => reject(signal.reason || new Error('LOCAL_AGENT_ABORTED'))
        signal?.addEventListener('abort', aborted, { once: true })
        if (signal?.aborted) aborted()
      })])
    } finally {
      clearInterval(timer)
      if (aborted) signal?.removeEventListener('abort', aborted)
    }
    onProgress?.({ id: 'hermes-local-model', title: '本地模型已就绪', status: 'completed' })
    return { HERMES_HOME: profile.home, OPENAI_BASE_URL: profile.baseUrl, OPENAI_API_KEY: 'ollama', OPENAI_MODEL: selected,
      NO_PROXY: '127.0.0.1,localhost,::1', ...(fs.existsSync('D:\\Git\\bin\\bash.exe') ? { HERMES_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe' } : {}) }
  }
}

module.exports = { HermesLocalRuntime, readProfile, localJson }
