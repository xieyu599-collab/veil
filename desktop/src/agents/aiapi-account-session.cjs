const fs = require('node:fs')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')

const ACCOUNT_URL = 'https://aiapi.market/api/user/self'
const LOGIN_URL = 'https://aiapi.market/sign-in'
const trustedPage = value => {
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'aiapi.market' && !url.username && !url.password && !url.port } catch { return false }
}
const trustedLoginPage = value => {
  if (trustedPage(value)) return true
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username && !url.password } catch { return false }
}

// The site's own session stays in a separate memory-only partition. No remote
// page gets our preload, IPC bridge, local files, or native Agent credentials.
class AiapiAccountSession {
  constructor({ BrowserWindow, session, safeStorage, storagePath, onConnected = () => {}, parent = () => null }) {
    Object.assign(this, { BrowserWindow, session, safeStorage, storagePath, onConnected, parent })
    this.userId = 0
    this.window = null
    this.timer = null
    this.capturing = false
    this.generation = 0
    this.encryptedCookies = ''
    this.restoring = null
    try {
      const saved = JSON.parse(fs.readFileSync(storagePath, 'utf8'))
      if (Number.isSafeInteger(saved.userId) && saved.userId > 0 && typeof saved.encryptedCookies === 'string' && saved.encryptedCookies.length <= 256 * 1024) {
        this.userId = saved.userId; this.encryptedCookies = saved.encryptedCookies
      }
    } catch { /* optional account session, encrypted through OS secure storage */ }
  }
  partition() { return this.session.fromPartition('co-worker-aiapi-account') }
  readySession() {
    if (this.restoring) return this.restoring
    const generation = this.generation
    this.restoring = Promise.resolve().then(async () => {
      const partition = this.partition()
      if (!this.encryptedCookies) return partition
      if (!this.safeStorage.isEncryptionAvailable()) throw new Error('account-login-required')
      const cookies = JSON.parse(this.safeStorage.decryptString(Buffer.from(this.encryptedCookies, 'base64')))
      if (!Array.isArray(cookies) || cookies.length > 64) throw new Error('account-login-required')
      for (const cookie of cookies) {
        if (generation !== this.generation) throw new Error('account-login-required')
        if (typeof cookie.name !== 'string' || typeof cookie.value !== 'string' || cookie.value.length > 8192 || typeof cookie.path !== 'string' || !cookie.path.startsWith('/')) throw new Error('account-login-required')
        await partition.cookies.set({ url: 'https://aiapi.market', name: cookie.name, value: cookie.value, path: cookie.path,
          secure: true, httpOnly: cookie.httpOnly === true,
          ...(Number.isFinite(cookie.expirationDate) ? { expirationDate: cookie.expirationDate } : {}) })
      }
      return partition
    })
    return this.restoring
  }
  async persist(id, generation = this.generation) {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('account-login-required')
    const cookies = (await this.partition().cookies.get({ url: 'https://aiapi.market' })).slice(0, 64)
      .map(({ name, value, path, httpOnly, expirationDate }) => ({ name, value, path, httpOnly, expirationDate }))
    if (!cookies.length) throw new Error('account-login-required')
    const text = JSON.stringify(cookies)
    const encrypted = this.safeStorage.encryptString(text)
    if (!Buffer.isBuffer(encrypted) || this.safeStorage.decryptString(encrypted) !== text) throw new Error('account-login-required')
    if (generation !== this.generation) throw new Error('account-login-required')
    this.encryptedCookies = encrypted.toString('base64')
    atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, userId: id, encryptedCookies: this.encryptedCookies }))
  }
  async read() {
    if (!this.userId) return null
    const response = await (await this.readySession()).fetch(ACCOUNT_URL, {
      method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { 'New-Api-User': String(this.userId) }, signal: AbortSignal.timeout(12000),
    })
    const text = await response.text()
    if (text.length > 256 * 1024) throw new Error('account-unavailable')
    const payload = JSON.parse(text)
    if (!response.ok || payload?.success !== true) throw new Error('account-login-required')
    const data = payload.data
    if (!data || !Number.isSafeInteger(data.id) || data.id !== this.userId) throw new Error('account-unavailable')
    // Whitelist before returning any remote account data to the wallet service.
    return { quota: data.quota, used_quota: data.used_quota, request_count: data.request_count }
  }
  async connect() {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('LOCAL_AIAPI_ENCRYPTION_UNAVAILABLE')
    if (this.window && !this.window.isDestroyed()) { this.window.show(); this.window.focus(); return true }
    let partition
    try { partition = await this.readySession() }
    catch { this.encryptedCookies = ''; this.restoring = null; partition = await this.readySession() }
    if (this.window && !this.window.isDestroyed()) { this.window.show(); this.window.focus(); return true }
    partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    partition.setPermissionCheckHandler(() => false)
    const win = new this.BrowserWindow({
      width: 1100, height: 800, minWidth: 760, minHeight: 600, title: 'AI算力超市', parent: this.parent() || undefined, show: false,
      autoHideMenuBar: true, backgroundColor: '#101820',
      webPreferences: { session: partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false },
    })
    this.window = win
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); win.close() }
    })
    win.webContents.on('will-navigate', (event, url) => { if (!trustedLoginPage(url)) event.preventDefault() })
    win.webContents.on('will-redirect', (event, url) => { if (!trustedLoginPage(url)) event.preventDefault() })
    win.webContents.on('did-finish-load', () => { void this.capture() })
    win.webContents.on('did-navigate-in-page', () => { void this.capture() })
    this.timer = setInterval(() => { void this.capture() }, 1500)
    win.on('closed', () => { clearInterval(this.timer); this.timer = null; this.window = null })
    try {
      await win.loadURL(LOGIN_URL)
      if (!win.isDestroyed()) { win.show(); win.focus() }
    } catch {
      // A cancelled sign-in window is not a failed connection. Genuine load
      // failures must reach the existing localized error in the local UI.
      if (win.isDestroyed()) return true
      win.close()
      throw new Error('LOCAL_AIAPI_ACCOUNT_LOAD_FAILED')
    }
    return true
  }
  async capture() {
    const win = this.window
    if (this.capturing || !win || win.isDestroyed() || !trustedPage(win.webContents.getURL())) return
    this.capturing = true
    const generation = this.generation
    const previous = this.userId
    try {
      // Read only the public user ID needed by the site's own session API.
      // Passwords, localStorage tokens and cookies never cross this boundary.
      const id = await win.webContents.executeJavaScript(`(() => {
        if (location.origin !== 'https://aiapi.market') return 0;
        try { const value = JSON.parse(localStorage.getItem('user') || 'null'); return Number.isSafeInteger(value?.id) && value.id > 0 ? value.id : 0 } catch { return 0 }
      })()`)
      if (generation !== this.generation || !Number.isSafeInteger(id) || id <= 0) return
      this.userId = id
      await this.read()
      if (generation !== this.generation) return
      await this.persist(id, generation)
      if (generation !== this.generation) return
      this.onConnected()
      if (!win.isDestroyed()) win.close()
    } catch { if (generation === this.generation) this.userId = previous }
    finally { this.capturing = false }
  }
  async disconnect() {
    const restoring = this.restoring
    this.generation++
    this.userId = 0
    this.encryptedCookies = ''
    if (this.window && !this.window.isDestroyed()) this.window.close()
    await restoring?.catch(() => {})
    await this.partition().clearStorageData({ storages: ['cookies', 'localstorage'] })
    this.restoring = null
    fs.rmSync(this.storagePath, { force: true })
  }
}

module.exports = { AiapiAccountSession, ACCOUNT_URL, LOGIN_URL, trustedPage }
