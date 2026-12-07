const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { profile } = require('./shared-ssh-servers.cjs')

const fail = code => new Error(`SSH_TERMINAL_${code}`)
const MAX_BUFFER = 256 * 1024
const SSH_FAILURE_REASONS = Object.freeze({
  HOST_KEY: 'HOST_KEY',
  AUTH: 'AUTH',
  NETWORK: 'NETWORK',
  IDENTITY: 'IDENTITY',
  CONFIG: 'CONFIG',
  UNKNOWN: 'UNKNOWN',
})

// Terminal data stays unchanged; structured status events carry only a stable
// category rather than copying diagnostics, paths or authentication details.
function classifySshFailure(output, exitCode = 255) {
  if (Number(exitCode) === 0) return null
  const text = String(output || '').toLowerCase()
  if (/host key verification failed|remote host identification has changed|no matching host key type found|offending .* key in/.test(text)) {
    return SSH_FAILURE_REASONS.HOST_KEY
  }
  if (/could not open identity file|identity file .* (?:type -1|not accessible)|load key .* (?:failed|invalid format|permission denied)|error in libcrypto|bad permissions|unprotected private key file|private key file is not accessible/.test(text)) {
    return SSH_FAILURE_REASONS.IDENTITY
  }
  if (/permission denied(?:\s*\([^\n)]*\))?|authentication failed|too many authentication failures|sign_and_send_pubkey|no supported authentication methods available/.test(text)) {
    return SSH_FAILURE_REASONS.AUTH
  }
  if (/bad configuration option|no argument after keyword|missing argument|extra arguments at end of command line/.test(text)) {
    return SSH_FAILURE_REASONS.CONFIG
  }
  if (/connection refused|connection timed out|operation timed out|network is unreachable|no route to host|could not resolve hostname|could not resolve host|connection reset|connection closed|ssh_exchange_identification|kex_exchange_identification|actively refused|connect to host/.test(text)) {
    return SSH_FAILURE_REASONS.NETWORK
  }
  return SSH_FAILURE_REASONS.UNKNOWN
}

function dimensions(cols, rows) {
  if (![cols, rows].every(Number.isInteger) || cols < 2 || cols > 500 || rows < 2 || rows > 250) throw fail('INVALID')
}

// Sessions are owned by the trusted local workbench renderer. No command,
// executable, credential, environment or local working directory comes from UI.
class SshTerminalSessions {
  constructor({ getServers, send, spawnPty, home = os.homedir(), sshExists = fs.existsSync }) {
    Object.assign(this, { getServers, send, home, sshExists })
    this.spawnPty = spawnPty || ((...args) => require('@lydell/node-pty').spawn(...args))
    this.entries = new Map()
  }
  servers() {
    return this.getServers().list().map(({ id, label, host, port, username }) => ({ id, label, host, port, username }))
  }
  get(id) {
    const entry = typeof id === 'string' && this.entries.get(id)
    if (!entry) throw fail('NOT_FOUND')
    return entry
  }
  create(serverId) {
    if (this.entries.size >= 12) throw fail('LIMIT')
    const source = this.getServers().list().find(row => row.id === serverId)
    if (!source) throw fail('NOT_FOUND')
    const { lastCheck, ...input } = source
    const server = profile(input)
    const entry = { id: randomUUID(), server, status: 'idle', seq: 0, pending: new Map(), bytes: 0, diagnostic: '' }
    this.entries.set(entry.id, entry)
    return { id: entry.id, serverId: server.id, label: server.label }
  }
  start(id, cols, rows) {
    dimensions(cols, rows)
    const entry = this.get(id)
    if (entry.pty || entry.status !== 'idle') throw fail('INVALID')
    const server = entry.server
    const executable = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh'
    const env = {}
    // Windows OpenSSH exits with code 255 and no stderr without ProgramData.
    for (const name of ['SystemRoot', 'WINDIR', 'ProgramData', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'HOME', 'TEMP', 'TMP', 'LANG']) {
      if (process.env[name]) env[name] = process.env[name]
    }
    env.TERM = 'xterm-256color'
    const args = ['-tt', '-e', 'none', '-o', 'PermitLocalCommand=no', '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes',
      '-o', 'ConnectTimeout=15', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=20',
      '-o', 'ServerAliveCountMax=3', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-i', path.join(this.home, '.ssh', server.keyName), '-p', String(server.port), `${server.username}@${server.host}`]
    try {
      const pty = this.spawnPty(executable, args, { name: 'xterm-256color', cols, rows, cwd: this.home, env })
      entry.pty = pty
      entry.status = 'connecting'
      entry.data = pty.onData(data => this.output(entry, data))
      entry.exit = pty.onExit(({ exitCode }) => {
        entry.status = 'closed'
        const code = Number.isInteger(exitCode) ? exitCode : -1
        const reason = !entry.connected || code === 255 ? classifySshFailure(entry.diagnostic, code) : null
        entry.diagnostic = ''
        this.send({ type: 'exit', id, exitCode: code, ...(reason ? { reason } : {}) })
      })
    } catch (error) {
      entry.status = 'closed'
      try { entry.pty?.kill() } catch {}
      entry.pty = null
      if (!this.sshExists(executable)) throw fail('SSH_MISSING')
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw fail('LAUNCH_DENIED')
      throw fail('PTY_UNAVAILABLE')
    }
    return true
  }
  output(entry, data) {
    if (!['connecting', 'active'].includes(entry.status)) return
    entry.diagnostic = `${entry.diagnostic}${data}`.slice(-8192)
    if (entry.status === 'connecting' && classifySshFailure(data) === SSH_FAILURE_REASONS.UNKNOWN
        && !/(?:^|\s)ssh:/i.test(entry.diagnostic)) {
      entry.status = 'active'
      entry.connected = true
      this.send({ type: 'state', id: entry.id, state: 'active' })
    }
    for (let offset = 0; offset < data.length;) {
      let end = Math.min(offset + 16384, data.length)
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
      const text = data.slice(offset, end)
      const seq = ++entry.seq, bytes = Buffer.byteLength(text)
      entry.pending.set(seq, bytes); entry.bytes += bytes
      this.send({ type: 'data', id: entry.id, seq, data: text })
      offset = end
      if (entry.bytes >= MAX_BUFFER && !entry.paused && entry.pty.pause && entry.pty.resume) {
        entry.paused = true
        entry.pty.pause()
      }
      if (entry.bytes > 4 * MAX_BUFFER) {
        entry.status = 'closed'
        entry.pty.kill()
        this.send({ type: 'overflow', id: entry.id })
        break
      }
    }
  }
  acknowledge(id, seq) {
    const entry = this.get(id)
    if (!Number.isSafeInteger(seq) || !entry.pending.has(seq)) throw fail('INVALID')
    entry.bytes -= entry.pending.get(seq); entry.pending.delete(seq)
    if (entry.paused && entry.bytes < MAX_BUFFER / 2 && ['connecting', 'active'].includes(entry.status) && entry.pty.resume) {
      entry.paused = false
      entry.pty.resume()
    }
    return true
  }
  input(id, data) {
    const entry = this.get(id)
    if (entry.status !== 'active' || typeof data !== 'string' || !data.length || data.length > 65536) throw fail('INVALID')
    entry.pty.write(data)
    return true
  }
  resize(id, cols, rows) {
    dimensions(cols, rows)
    const entry = this.get(id)
    if (entry.status === 'active') entry.pty.resize(cols, rows)
    return true
  }
  close(id) {
    const entry = this.get(id)
    const running = entry.status !== 'closed'
    entry.status = 'closed'
    entry.diagnostic = ''
    entry.data?.dispose(); entry.exit?.dispose()
    try { if (running) entry.pty?.kill() } catch {}
    this.entries.delete(id)
    return true
  }
  dispose() { for (const id of this.entries.keys()) this.close(id) }
}

module.exports = { SshTerminalSessions, dimensions, classifySshFailure, SSH_FAILURE_REASONS }
