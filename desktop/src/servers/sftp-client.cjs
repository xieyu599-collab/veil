const { spawn } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const { classifySshFailure } = require('./ssh-terminal-sessions.cjs')

const fail = code => Object.assign(new Error(`SFTP_${code}`), { code: `SFTP_${code}` })
const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b }
const u64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(value)); return b }
const str = value => { const b = Buffer.from(value); return Buffer.concat([u32(b.length), b]) }
const packet = (type, ...parts) => { const data = Buffer.concat([Buffer.from([type]), ...parts]); return Buffer.concat([u32(data.length), data]) }

class Reader {
  constructor(data) { this.data = data; this.offset = 0 }
  take(size) {
    if (!Number.isSafeInteger(size) || size < 0 || this.offset + size > this.data.length) throw fail('PROTOCOL')
    const value = this.data.subarray(this.offset, this.offset + size); this.offset += size; return value
  }
  int() { return this.take(4).readUInt32BE() }
  long() { const value = this.take(8).readBigUInt64BE(); if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('LIMIT'); return Number(value) }
  bytes() { return this.take(this.int()) }
  text() { return this.bytes().toString('utf8') }
  attrs() {
    const flags = this.int(), value = {}
    if (flags & ~0x8000000f) throw fail('PROTOCOL')
    if (flags & 1) value.size = this.long()
    if (flags & 2) { this.int(); this.int() }
    if (flags & 4) value.mode = this.int()
    if (flags & 8) { this.int(); value.modified = this.int() * 1000 }
    if (flags & 0x80000000) {
      const count = this.int(); if (count > 128) throw fail('PROTOCOL')
      for (let i = 0; i < count; i++) { this.bytes(); this.bytes() }
    }
    return value
  }
}

// SFTP v3 runs over the native OpenSSH subsystem. Authentication, encrypted
// keys and known_hosts (including hashed hosts) remain OpenSSH's responsibility.
// No remote shell command or renderer-supplied executable is used.
class SftpClient {
  constructor({ server, home = os.homedir(), spawnFn = spawn, timeout = 20000 }) {
    Object.assign(this, { server, home, spawn: spawnFn, timeout })
    this.pending = new Map(); this.sequence = 0; this.buffer = Buffer.alloc(0); this.extensions = new Set()
    this.closed = false; this.diagnostic = ''
  }
  connect() {
    if (this.closed) return Promise.reject(fail('DISCONNECTED'))
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve; this.rejectReady = reject
      this.readyTimer = setTimeout(() => this.stop(fail('TIMEOUT')), this.timeout)
      const server = this.server
      const executable = process.platform === 'win32'
        ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh'
      const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'PermitLocalCommand=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
        '-o', 'ConnectTimeout=15', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3',
        '-i', path.join(this.home, '.ssh', server.keyName), '-p', String(server.port), '-s', `${server.username}@${server.host}`, 'sftp']
      try {
        this.child = this.spawn(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        this.child.stdout.on('data', data => { try { this.receive(data) } catch { this.stop(fail('PROTOCOL')) } })
        this.child.stderr.on('data', data => { this.diagnostic = (this.diagnostic + data.toString()).slice(-8192) })
        this.child.stdin.on('error', () => this.stop(fail('DISCONNECTED')))
        this.child.once('error', () => this.stop(fail('UNAVAILABLE')))
        this.child.once('close', () => this.stop(fail(classifySshFailure(this.diagnostic) || 'DISCONNECTED')))
        this.child.stdin.write(packet(1, u32(3)))
      } catch { this.stop(fail('UNAVAILABLE')) }
    })
    return this.ready
  }
  receive(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.buffer.length > 2 * 1024 * 1024) throw fail('PROTOCOL')
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE()
      if (size < 5 || size > 1024 * 1024) throw fail('PROTOCOL')
      if (this.buffer.length < size + 4) return
      const data = this.buffer.subarray(4, size + 4); this.buffer = this.buffer.subarray(size + 4)
      const type = data[0], reader = new Reader(data.subarray(1))
      if (type === 2) {
        if (this.version || reader.int() !== 3) throw fail('PROTOCOL')
        while (reader.offset < reader.data.length) { const key = reader.text(); reader.text(); this.extensions.add(key) }
        this.version = 3; clearTimeout(this.readyTimer); this.resolveReady(this)
        continue
      }
      const id = reader.int(), request = this.pending.get(id)
      if (!request) throw fail('PROTOCOL')
      let status
      if (type === 101) {
        status = reader.int(); reader.text(); reader.text()
        if (reader.offset !== reader.data.length) throw fail('PROTOCOL')
      } else if (![102, 103, 104, 105, 201].includes(type)) throw fail('PROTOCOL')
      // Validate the status frame before detaching its waiter, so malformed
      // responses cannot leave an unresolved promise with no timeout.
      this.pending.delete(id); clearTimeout(request.timer)
      if (type === 101) {
        if (status === 0) request.resolve(null)
        else request.reject(Object.assign(fail(({ 1: 'EOF', 2: 'NOT_FOUND', 3: 'PERMISSION', 11: 'EXISTS' })[status] || 'REMOTE'), { status }))
      } else request.resolve({ type, reader })
    }
  }
  async request(type, ...parts) {
    await this.connect()
    if (this.closed) throw fail('DISCONNECTED')
    if (this.pending.size >= 64) throw fail('BUSY')
    return new Promise((resolve, reject) => {
      const id = ++this.sequence
      const timer = setTimeout(() => this.stop(fail('TIMEOUT')), this.timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(packet(type, u32(id), ...parts))
    })
  }
  async expect(type, expected, ...parts) {
    const response = await this.request(type, ...parts)
    if (!response || response.type !== expected) throw fail('PROTOCOL')
    return response.reader
  }
  async realpath(value) {
    const reader = await this.expect(16, 104, str(value))
    if (reader.int() !== 1) throw fail('PROTOCOL')
    return reader.text()
  }
  async stat(value, follow = false) { return (await this.expect(follow ? 17 : 7, 105, str(value))).attrs() }
  async open(value, flags) {
    const attrs = flags & 8 ? [u32(4), u32(0o600)] : [u32(0)]
    return (await this.expect(3, 102, str(value), u32(flags), ...attrs)).bytes()
  }
  async closeHandle(handle) { await this.request(4, str(handle)) }
  async read(handle, offset, size) {
    try {
      const data = (await this.expect(5, 103, str(handle), u64(offset), u32(size))).bytes()
      if (!data.length || data.length > size) throw fail('PROTOCOL')
      return data
    } catch (error) { if (error.code === 'SFTP_EOF') return Buffer.alloc(0); throw error }
  }
  async write(handle, offset, data) { await this.request(6, str(handle), u64(offset), str(data)) }
  async list(value) {
    const handle = (await this.expect(11, 102, str(value))).bytes(), rows = []
    try {
      for (;;) {
        let reader
        try { reader = await this.expect(12, 104, str(handle)) }
        catch (error) { if (error.code === 'SFTP_EOF') break; throw error }
        const count = reader.int()
        if (count === 0 || count > 20000 || rows.length + count > 50000) throw fail('LIMIT')
        for (let i = 0; i < count; i++) {
          const name = reader.text(); reader.text(); const attrs = reader.attrs()
          if (name === '.' || name === '..') continue
          if (!name || name.includes('/') || /[\x00-\x1f\x7f]/.test(name)) continue
          const type = (attrs.mode || 0) & 0xf000
          rows.push({ name, size: attrs.size || 0, modified: attrs.modified || 0, type: type === 0x4000 ? 'directory' : type === 0xa000 ? 'link' : type === 0x8000 ? 'file' : 'other' })
        }
      }
    } finally { await this.closeHandle(handle).catch(() => {}) }
    return rows.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))
  }
  async mkdir(value) { await this.request(14, str(value), u32(0)) }
  async remove(value, directory = false) { await this.request(directory ? 15 : 13, str(value)) }
  async rename(from, to, replace = false) {
    if (replace) {
      if (!this.extensions.has('posix-rename@openssh.com')) throw fail('OVERWRITE_UNSUPPORTED')
      await this.request(200, str('posix-rename@openssh.com'), str(from), str(to))
    } else await this.request(18, str(from), str(to))
  }
  stop(error = fail('DISCONNECTED')) {
    if (this.closed) return
    this.closed = true; clearTimeout(this.readyTimer); this.rejectReady?.(error)
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error) }
    this.pending.clear(); this.buffer = Buffer.alloc(0); this.diagnostic = ''
    try { this.child?.kill() } catch {}
  }
}

module.exports = { SftpClient, Reader, u32, u64, str, packet, fail }
