const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { AiapiAccountSession, ACCOUNT_URL, LOGIN_URL, trustedPage } = require('../../src/agents/aiapi-account-session.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-wallet-session-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const writes = []
  let cleared = false
  const cookies = [{ name: 'session', value: 'synthetic-private-session', path: '/', httpOnly: true }]
  const partition = { cookies: { get: async () => cookies, set: async cookie => writes.push(cookie) },
    fetch: async (url, options) => {
      assert.equal(url, ACCOUNT_URL); assert.equal(options.headers['New-Api-User'], '42')
      assert.equal(options.redirect, 'error')
      return new Response(JSON.stringify({ success: true, data: { id: 42, quota: 500000, used_quota: 0, request_count: 1, access_token: 'private', email: 'private@example.com' } }))
    },
    clearStorageData: async () => { cleared = true }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from('encrypted:' + value), decryptString: value => String(value).replace(/^encrypted:/, '') }
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.closed = false
      this.webContents = new EventEmitter()
      this.webContents.getURL = () => 'https://aiapi.market/wallet'
      this.webContents.executeJavaScript = async () => 42
      this.webContents.setWindowOpenHandler = fn => { this.popupHandler = fn }
    }
    loadURL(url) { this.url = url; return Promise.resolve() }
    isDestroyed() { return this.closed }
    close() { this.closed = true; this.emit('closed') }
    show() {}
    focus() {}
  }
  const config = { BrowserWindow: Window, session: { fromPartition: name => { assert.equal(name, 'co-worker-aiapi-account'); return partition } }, safeStorage, storagePath: path.join(root, 'account.json') }
  const service = new AiapiAccountSession(config)
  t.after(() => service.window?.close())
  return { service, config, partition, writes, cleared: () => cleared }
}

test('remote login has no preload or Node access and blocks arbitrary navigation', async t => {
  const { service } = fixture(t)
  await service.connect()
  const win = service.window
  assert.equal(LOGIN_URL, 'https://aiapi.market/sign-in')
  assert.equal(win.url, LOGIN_URL)
  assert.equal(win.options.show, false)
  assert.equal(win.options.webPreferences.preload, undefined)
  assert.equal(win.options.webPreferences.nodeIntegration, false)
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.deepEqual(win.popupHandler(), { action: 'deny' })
  for (const url of ['file:///C:/private', 'https://aiapi.market.attacker.example', 'http://aiapi.market', 'https://user@aiapi.market']) {
    let blocked = false
    win.webContents.emit('will-navigate', { preventDefault: () => { blocked = true } }, url)
    assert.equal(blocked, true)
    assert.equal(trustedPage(url), false)
  }
})

test('failed navigation closes the empty window, clears polling and surfaces a retryable error', async t => {
  const { service, config } = fixture(t)
  let opened
  service.BrowserWindow = class extends config.BrowserWindow {
    constructor(options) { super(options); opened = this }
    loadURL() { return Promise.reject(new Error('net::ERR_CONNECTION_TIMED_OUT')) }
  }
  await assert.rejects(service.connect(), /LOCAL_AIAPI_ACCOUNT_LOAD_FAILED/)
  assert.equal(opened.isDestroyed(), true)
  assert.equal(service.window, null)
  assert.equal(service.timer, null)
  service.BrowserWindow = config.BrowserWindow
  assert.equal(await service.connect(), true)
  assert.equal(service.window.url, LOGIN_URL)
})

test('account data is whitelisted and session cookies are OS encrypted before persistence', async t => {
  const { service, config, writes, cleared } = fixture(t)
  await service.connect()
  await service.capture()
  assert.equal(service.window, null)
  assert.deepEqual(await service.read(), { quota: 500000, used_quota: 0, request_count: 1 })
  const disk = fs.readFileSync(config.storagePath, 'utf8')
  assert.equal(disk.includes('synthetic-private-session'), false)
  assert.equal(disk.includes('private@example.com'), false)
  const restored = new AiapiAccountSession(config)
  await restored.read()
  assert.equal(writes[0].url, 'https://aiapi.market')
  assert.equal(writes[0].secure, true)
  await restored.disconnect()
  assert.equal(cleared(), true)
  assert.equal(fs.existsSync(config.storagePath), false)
  assert.equal(await restored.read(), null)
})

test('wrong account IDs and failed encryption never become connected account records', async t => {
  const { service, config, partition } = fixture(t)
  service.userId = 42
  partition.fetch = async () => new Response(JSON.stringify({ success: true, data: { id: 43, quota: 500000, used_quota: 0, request_count: 0 } }))
  await assert.rejects(service.read(), /account-unavailable/)
  config.safeStorage.isEncryptionAvailable = () => false
  await assert.rejects(service.connect(), /LOCAL_AIAPI_ENCRYPTION_UNAVAILABLE/)
  assert.equal(fs.existsSync(config.storagePath), false)
})
