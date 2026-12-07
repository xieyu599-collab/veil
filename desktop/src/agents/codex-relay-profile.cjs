const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')
const { systemChildEnvironment } = require('./cli/cli-discovery.cjs')

const execute = promisify(execFile)
const invalid = () => new Error('LOCAL_CODEX_RELAY_PROFILE_INVALID')

function readSmall(filename, maximum = 262144) {
  const stat = fs.statSync(filename)
  if (!stat.isFile() || stat.size > maximum) throw invalid()
  return fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')
}

function sessionVersion(directory) {
  const sessions = path.join(directory, 'sessions')
  const pending = [sessions]
  let visited = 0
  while (pending.length && visited++ < 256) {
    const current = pending.pop()
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }).reverse() } catch { continue }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const filename = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(filename)
      else if (entry.name.endsWith('.jsonl')) {
        let fd
        try {
          fd = fs.openSync(filename, 'r')
          const bytes = Buffer.alloc(65536)
          const size = fs.readSync(fd, bytes, 0, bytes.length, 0)
          const line = bytes.subarray(0, size).toString('utf8').split('\n')[0]
          const meta = JSON.parse(line)
          if (meta.type === 'session_meta' && /^[\w.+-]{1,60}$/.test(meta.payload?.cli_version || '')) return meta.payload.cli_version
        } catch { /* another rollout can supply its version */ }
        finally { if (fd !== undefined) fs.closeSync(fd) }
      }
    }
  }
  return ''
}

class CodexRelayProfile {
  constructor({ storagePath, home, executeFn = execute }) {
    Object.assign(this, { storagePath, home, execute: executeFn })
    this.cached = null
  }
  configured() {
    try {
      const saved = JSON.parse(readSmall(this.storagePath))
      if (saved.version !== 1 || !path.isAbsolute(saved.directory || '')) return null
      return { directory: fs.realpathSync(saved.directory) }
    } catch { return null }
  }
  async select(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || /[\u0000-\u001f]/.test(directory)) throw invalid()
    const resolved = fs.realpathSync(directory)
    const config = readSmall(path.join(resolved, 'config.toml'))
    const provider = config.match(/^\s*model_provider\s*=\s*["']([^"']+)["']/m)?.[1]
    if (!provider || provider === 'openai' || !fs.statSync(path.join(resolved, 'sessions')).isDirectory()) throw invalid()
    const previous = this.cached
    this.cached = null
    try { await this.runtime(resolved) } catch (error) { this.cached = previous; throw error }
    atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, directory: resolved }))
    return resolved
  }
  async runtime(directory = this.configured()?.directory) {
    if (!directory) return null
    if (this.cached?.directory === directory && fs.existsSync(this.cached.executable)) return this.cached
    const version = sessionVersion(directory)
    if (!version) throw new Error('LOCAL_CODEX_RELAY_RUNTIME_UNAVAILABLE')
    const extensions = path.join(this.home, '.vscode', 'extensions')
    let entries = []
    let compatible
    try { entries = fs.readdirSync(extensions, { withFileTypes: true }) } catch {}
    for (const entry of entries.filter(item => item.isDirectory() && /^openai\.chatgpt-/.test(item.name)).reverse()) {
      const executable = path.join(extensions, entry.name, 'bin', process.platform === 'win32' ? 'windows-x86_64' : process.platform === 'darwin' ? `macos-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}` : `linux-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`, process.platform === 'win32' ? 'codex.exe' : 'codex')
      if (!fs.existsSync(executable)) continue
      try {
        const result = await this.execute(executable, ['--version'], { windowsHide: true, timeout: 10000, maxBuffer: 4096 })
        const installed = result.stdout.trim().replace(/^codex-cli\s+/, '')
        const candidate = { directory, home: directory, executable, version: installed, source: 'relay', paginated: true }
        if (installed === version) return (this.cached = candidate)
        // VS Code removes older extension binaries during upgrades. The native
        // paginated protocol is available from 0.162 onward; indices still live
        // in Veil's isolated directory and errors never create a replacement thread.
        if (!compatible && /^0\.(\d+)\./.test(installed) && Number(installed.split('.')[1]) >= 162) compatible = candidate
      } catch { /* try another installed VS Code runtime */ }
    }
    if (compatible) return (this.cached = compatible)
    throw new Error('LOCAL_CODEX_RELAY_RUNTIME_UNAVAILABLE')
  }
  async environment(profile, environment) {
    const result = { ...environment }
    const key = profile.credentialKey
    if (profile.source !== 'relay' || !key) return result
    const file = path.join(profile.directory, '..', 'key.dpapi')
    if (process.platform !== 'win32' || !fs.existsSync(file)) {
      if (result[key]) return result
      throw new Error('LOCAL_CODEX_RELAY_CREDENTIAL_UNAVAILABLE')
    }
    readSmall(file, 65536)
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$secure = (Get-Content -LiteralPath $env:VEIL_CODEX_DPAPI_FILE -Raw).Trim() | ConvertTo-SecureString',
      'try { [Console]::Out.Write([Net.NetworkCredential]::new("", $secure).Password) } finally { $secure.Dispose() }',
    ].join('\n')
    try {
      const { stdout } = await this.execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        windowsHide: true, timeout: 10000, maxBuffer: 65536,
        env: { ...systemChildEnvironment(process.env, process.platform), VEIL_CODEX_DPAPI_FILE: file },
      })
      if (!stdout || stdout.length > 16384 || /[\r\n\u0000]/.test(stdout)) throw invalid()
      result[key] = stdout
      return result
    } catch { throw new Error('LOCAL_CODEX_RELAY_CREDENTIAL_UNAVAILABLE') }
  }
}

module.exports = { CodexRelayProfile, sessionVersion }
