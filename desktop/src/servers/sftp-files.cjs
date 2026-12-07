const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { SftpClient, fail } = require('./sftp-client.cjs')
const { profile } = require('./shared-ssh-servers.cjs')

const PREVIEW_LIMIT = 128 * 1024
const PAGE_SIZE = 250
const remotePath = value => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) throw fail('INVALID')
  return path.posix.normalize(value)
}
const fileName = value => {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 255 || value === '.' || value === '..' || /[\\/\x00-\x1f\x7f]/.test(value)) throw fail('INVALID')
  return value
}
const absent = async (client, name) => {
  try { return await client.stat(name) } catch (error) { if (error.code === 'SFTP_NOT_FOUND') return null; throw error }
}
const sameFile = (a, b) => a?.size === b?.size && a?.modified === b?.modified && a?.mode === b?.mode
const publicError = error => /^SFTP_[A-Z_]+$/.test(error?.code || '') ? error.code : 'SFTP_UNAVAILABLE'

// Native dialogs and streaming transfers stay in main. Agent query APIs never
// reference this service. Only two transfers run at once, with bounded history.
class SftpFiles {
  constructor({ getServers, home, spawnFn, dialog, getMainWindow, send, isShutdownStarted = () => false, getLocale = () => 'en', clientFactory }) {
    Object.assign(this, { getServers, home, spawnFn, dialog, getMainWindow, send, isShutdownStarted, getLocale })
    this.clientFactory = clientFactory || (server => new SftpClient({ server, home, spawnFn }))
    this.sessions = new Map(); this.tasks = new Map(); this.running = 0; this.closed = false
  }
  get(id) {
    const session = typeof id === 'string' && this.sessions.get(id)
    if (!session || session.closed) throw fail('NOT_FOUND')
    return session
  }
  async open(serverId) {
    if (this.closed || this.isShutdownStarted()) throw fail('SHUTTING_DOWN')
    if (this.sessions.size >= 8) throw fail('LIMIT')
    const source = this.getServers().list().find(row => row.id === serverId)
    if (!source) throw fail('NOT_FOUND')
    const { lastCheck, ...input } = source, server = profile(input), client = this.clientFactory(server)
    const id = randomUUID(), session = { id, server, client, closed: false, listing: null }
    this.sessions.set(id, session)
    try {
      await client.connect()
      const directory = remotePath(await client.realpath('.'))
      this.get(id)
      return { id, serverId, directory }
    } catch (error) { client.stop(); this.sessions.delete(id); throw error }
  }
  async list(id, directory, offset = 0) {
    const session = this.get(id), target = remotePath(directory)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50000) throw fail('INVALID')
    if (session.listBusy) throw fail('BUSY')
    session.listBusy = true
    try {
      if (offset === 0) session.listing = { directory: target, rows: await session.client.list(target) }
      const listing = session.listing
      if (!listing || listing.directory !== target) throw fail('STALE')
      return { directory: target, rows: listing.rows.slice(offset, offset + PAGE_SIZE), total: listing.rows.length, offset }
    } finally { session.listBusy = false }
  }
  async preview(id, value) {
    const session = this.get(id), file = remotePath(value)
    if (session.previewBusy) throw fail('BUSY')
    session.previewBusy = true
    let handle
    try {
      const attrs = await session.client.stat(file, true)
      if ((attrs.mode & 0xf000) === 0x4000) return { directory: remotePath(await session.client.realpath(file)) }
      if ((attrs.mode & 0xf000) !== 0x8000 || attrs.size > PREVIEW_LIMIT) throw fail('PREVIEW_LIMIT')
      handle = await session.client.open(file, 1)
      const chunks = []; let offset = 0
      while (offset <= PREVIEW_LIMIT) {
        const chunk = await session.client.read(handle, offset, Math.min(32768, PREVIEW_LIMIT + 1 - offset))
        if (!chunk.length) break
        chunks.push(chunk); offset += chunk.length
      }
      const bytes = Buffer.concat(chunks)
      if (bytes.length > PREVIEW_LIMIT || bytes.includes(0)) throw fail('PREVIEW_LIMIT')
      let text
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw fail('PREVIEW_LIMIT') }
      return { name: path.posix.basename(file), text }
    } finally {
      if (handle) await session.client.closeHandle(handle).catch(() => {})
      session.previewBusy = false
    }
  }
  async confirm(session, target, type) {
    const zh = this.getLocale().startsWith('zh')
    const result = await this.dialog.showMessageBox(this.getMainWindow(), {
      type: 'warning', defaultId: 1, cancelId: 1, noLink: true,
      buttons: [type === 'delete' ? (zh ? '删除' : 'Delete') : (zh ? '替换' : 'Replace'), zh ? '取消' : 'Cancel'],
      message: type === 'delete' ? (zh ? '删除这个远程项目？' : 'Delete this remote item?') : (zh ? '替换已有的远程文件？' : 'Replace the existing remote file?'),
      detail: `${session.server.label}\n${target}${type === 'delete' ? (zh ? '\n文件夹必须为空，不会递归删除。' : '\nFolders must be empty. No recursive deletion.') : ''}`,
    })
    return result.response === 0
  }
  async upload(id, directory) {
    this.get(id); remotePath(directory)
    const choice = await this.dialog.showOpenDialog(this.getMainWindow(), { properties: ['openFile', 'multiSelections'] })
    if (choice.canceled) return []
    return this.drop(id, directory, choice.filePaths)
  }
  async drop(id, directory, paths) {
    const session = this.get(id), dir = remotePath(directory)
    if (!Array.isArray(paths) || !paths.length || paths.length > 50) throw fail('LIMIT')
    const files = []
    for (const local of paths) {
      if (typeof local !== 'string' || !path.isAbsolute(local) || local.length > 32768 || local.includes('\0')) throw fail('INVALID')
      const info = await fs.lstat(local).catch(() => { throw fail('LOCAL_READ') })
      if (!info.isFile() || !Number.isSafeInteger(info.size)) throw fail('LOCAL_READ')
      files.push({ local, info, remote: path.posix.join(dir, fileName(path.basename(local))) })
    }
    this.get(id); this.reserve(files.length)
    const rows = files.map(file => this.enqueue(session, 'upload', file))
    this.pump(); return rows
  }
  async download(id, value) {
    const session = this.get(id), remote = remotePath(value), attrs = await session.client.stat(remote, true)
    if ((attrs.mode & 0xf000) !== 0x8000 || !Number.isSafeInteger(attrs.size)) throw fail('INVALID')
    const choice = await this.dialog.showSaveDialog(this.getMainWindow(), { defaultPath: path.posix.basename(remote) })
    if (choice.canceled || !choice.filePath) return null
    this.get(id); this.reserve(1)
    const localInfo = await fs.lstat(choice.filePath).catch(error => { if (error.code !== 'ENOENT') throw fail('LOCAL_WRITE'); return null })
    if (localInfo && !localInfo.isFile()) throw fail('LOCAL_WRITE')
    const row = this.enqueue(session, 'download', { local: choice.filePath, localInfo, remote, attrs })
    this.pump(); return row
  }
  reserve(count) {
    for (const [id, task] of this.tasks) if (this.tasks.size + count > 100 && !['queued', 'running'].includes(task.status)) this.tasks.delete(id)
    if (this.tasks.size + count > 100) throw fail('LIMIT')
  }
  enqueue(session, kind, details) {
    const task = { id: randomUUID(), sessionId: session.id, server: session.server, kind, ...details,
      name: path.posix.basename(details.remote), total: details.info?.size ?? details.attrs?.size ?? 0,
      transferred: 0, speed: 0, status: 'queued', cancelled: false, error: null }
    this.tasks.set(task.id, task); this.emit(task); return this.publicTask(task)
  }
  publicTask(task) {
    return Object.fromEntries(['id', 'sessionId', 'kind', 'name', 'total', 'transferred', 'speed', 'status', 'error'].map(key => [key, task[key]]))
  }
  emit(task, force = true) {
    const now = Date.now()
    if (!force && now - (task.lastEvent || 0) < 120) return
    task.speed = task.started ? Math.round(task.transferred * 1000 / Math.max(1, now - task.started)) : 0
    task.lastEvent = now; this.send?.({ type: 'transfer', task: this.publicTask(task) })
  }
  transfers(id) { this.get(id); return [...this.tasks.values()].filter(task => task.sessionId === id).map(task => this.publicTask(task)) }
  pump() {
    if (this.closed) return
    for (const task of this.tasks.values()) {
      if (this.running >= 2) break
      if (task.status !== 'queued') continue
      this.running++; task.status = 'running'; task.started = Date.now(); this.emit(task)
      task.promise = this.transfer(task).then(() => {
        task.status = 'completed'; task.error = null
      }, error => {
        task.status = task.cancelled ? 'cancelled' : 'failed'; task.error = task.cancelled ? null : publicError(error)
      }).finally(() => {
        task.client?.stop(); task.client = null; this.running--; this.emit(task); this.pump()
      })
    }
  }
  check(task) { if (task.cancelled || this.closed) throw fail('CANCELLED') }
  async transfer(task) {
    const client = this.clientFactory(task.server); task.client = client
    let localHandle, remoteHandle, temporary, committed = false, temporaryCreated = false
    try {
      await client.connect(); this.check(task)
      if (task.kind === 'upload') {
        localHandle = await fs.open(task.local, 'r')
        const current = await localHandle.stat()
        if (!current.isFile() || current.size !== task.info.size || current.mtimeMs !== task.info.mtimeMs || current.ino !== task.info.ino) throw fail('CONFLICT')
        const before = await absent(client, task.remote)
        if (before) {
          if ((before.mode & 0xf000) !== 0x8000) throw fail('CONFLICT')
          if (!await this.confirm({ server: task.server }, task.remote, 'replace')) throw fail('DECLINED')
        }
        this.check(task)
        temporary = path.posix.join(path.posix.dirname(task.remote), `.veil-upload-${task.id}.part`)
        remoteHandle = await client.open(temporary, 2 | 8 | 32); temporaryCreated = true
        const buffer = Buffer.alloc(32768)
        for (let offset = 0; offset < current.size;) {
          const writes = []
          // Pipeline at most 8 x 32 KB over SSH, avoiding one network round
          // trip per block while keeping memory bounded per transfer.
          for (let index = 0; index < 8 && offset < current.size; index++) {
            this.check(task)
            const { bytesRead } = await localHandle.read(buffer, 0, Math.min(buffer.length, current.size - offset), offset)
            if (!bytesRead) throw fail('CONFLICT')
            const write = client.write(remoteHandle, offset, Buffer.from(buffer.subarray(0, bytesRead)))
            writes.push(write.then(() => null, error => error)); offset += bytesRead
          }
          const errors = await Promise.all(writes)
          if (errors.some(Boolean)) throw errors.find(Boolean)
          task.transferred = offset; this.emit(task, false)
        }
        const finalLocal = await localHandle.stat()
        if (finalLocal.size !== current.size || finalLocal.mtimeMs !== current.mtimeMs) throw fail('CONFLICT')
        await client.closeHandle(remoteHandle); remoteHandle = null; this.check(task)
        const after = await absent(client, task.remote)
        if (before ? !sameFile(before, after) : after !== null) throw fail('CONFLICT')
        this.check(task); task.committing = true
        await client.rename(temporary, task.remote, Boolean(before)); committed = true
      } else {
        const attrs = await client.stat(task.remote, true)
        if (!sameFile(attrs, task.attrs)) throw fail('CONFLICT')
        temporary = path.join(path.dirname(task.local), `.veil-download-${task.id}.part`)
        localHandle = await fs.open(temporary, 'wx', 0o600); temporaryCreated = true
        remoteHandle = await client.open(task.remote, 1)
        for (let offset = 0; offset < attrs.size;) {
          this.check(task)
          const reads = []
          for (let index = 0, position = offset; index < 8 && position < attrs.size; index++, position += 32768) {
            reads.push(client.read(remoteHandle, position, Math.min(32768, attrs.size - position)))
          }
          const blocks = await Promise.all(reads)
          for (const data of blocks) {
            this.check(task)
            if (data.length !== Math.min(32768, attrs.size - offset)) throw fail('CONFLICT')
            let written = 0
            while (written < data.length) { const result = await localHandle.write(data, written, data.length - written, offset + written); if (!result.bytesWritten) throw fail('LOCAL_WRITE'); written += result.bytesWritten }
            offset += data.length
          }
          task.transferred = offset; this.emit(task, false)
        }
        if (!sameFile(attrs, await client.stat(task.remote, true))) throw fail('CONFLICT')
        await localHandle.sync(); await localHandle.close(); localHandle = null; this.check(task)
        const after = await fs.lstat(task.local).catch(error => { if (error.code !== 'ENOENT') throw error; return null })
        if (task.localInfo ? !after?.isFile() || after.ino !== task.localInfo.ino || after.mtimeMs !== task.localInfo.mtimeMs || after.size !== task.localInfo.size : after !== null) throw fail('CONFLICT')
        this.check(task); task.committing = true
        if (task.localInfo) await fs.rename(temporary, task.local)
        else { await fs.link(temporary, task.local); await fs.unlink(temporary) }
        committed = true
      }
    } finally {
      await localHandle?.close().catch(() => {})
      if (remoteHandle) await client.closeHandle(remoteHandle).catch(() => {})
      if (temporaryCreated && !committed) {
        if (task.kind === 'download') await fs.unlink(temporary).catch(() => {})
        else {
          const cleanup = client.closed ? this.sessions.get(task.sessionId)?.client : client
          await cleanup?.remove(temporary).catch(() => {})
        }
      }
    }
  }
  cancel(id, taskId) {
    this.get(id); const task = this.tasks.get(taskId)
    if (!task || task.sessionId !== id) throw fail('NOT_FOUND')
    if (!['queued', 'running'].includes(task.status)) return false
    if (task.committing) return false
    task.cancelled = true
    if (task.status === 'queued') task.status = 'cancelled'
    task.client?.stop(fail('CANCELLED')); this.emit(task); return true
  }
  retry(id, taskId) {
    this.get(id); const task = this.tasks.get(taskId)
    if (!task || task.sessionId !== id || !['failed', 'cancelled'].includes(task.status)) throw fail('INVALID')
    Object.assign(task, { status: 'queued', transferred: 0, speed: 0, cancelled: false, committing: false, error: null, started: null, lastEvent: 0 })
    this.emit(task); this.pump(); return this.publicTask(task)
  }
  async mkdir(id, directory, name) {
    await this.get(id).client.mkdir(path.posix.join(remotePath(directory), fileName(name))); return true
  }
  async rename(id, value, name) {
    const session = this.get(id), from = remotePath(value)
    if (from === '/') throw fail('INVALID')
    const to = path.posix.join(path.posix.dirname(from), fileName(name))
    if (from === to) return true
    if (await absent(session.client, to)) throw fail('EXISTS')
    await session.client.rename(from, to); return true
  }
  async remove(id, value) {
    const session = this.get(id), target = remotePath(value)
    if (target === '/') throw fail('INVALID')
    const before = await session.client.stat(target)
    if (!await this.confirm(session, target, 'delete')) return false
    this.get(id)
    if (!sameFile(before, await session.client.stat(target))) throw fail('CONFLICT')
    await session.client.remove(target, (before.mode & 0xf000) === 0x4000); return true
  }
  async close(id) {
    const session = this.get(id)
    for (const task of this.tasks.values()) if (task.sessionId === id && ['queued', 'running'].includes(task.status)) this.cancel(id, task.id)
    await Promise.allSettled([...this.tasks.values()].filter(task => task.sessionId === id && task.promise).map(task => task.promise))
    session.closed = true; session.client.stop(); this.sessions.delete(id)
    for (const [taskId, task] of this.tasks) if (task.sessionId === id) this.tasks.delete(taskId)
    return true
  }
  async closeAll() { this.closed = true; await Promise.allSettled([...this.sessions.keys()].map(id => this.close(id))) }
}

module.exports = { SftpFiles, remotePath, fileName, PREVIEW_LIMIT, PAGE_SIZE, publicError }
