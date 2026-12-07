const fs = require('node:fs')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')

const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const USAGE_URL = 'https://platform.deepseek.com/usage'
const MAX_RESPONSE_BYTES = 64 * 1024
const CURRENCIES = new Set(['CNY', 'USD'])

function amount(value) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,6})?$/.test(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeBalance(payload) {
  const isAvailable = typeof payload?.is_available === 'boolean' ? payload.is_available : null
  const entries = Array.isArray(payload?.balance_infos) ? payload.balance_infos.slice(0, 4) : []
  const balances = entries.flatMap(entry => {
    if (!entry || !CURRENCIES.has(entry.currency)) return []
    const balance = { currency: entry.currency }
    for (const [source, target] of [['total_balance', 'total'], ['granted_balance', 'granted'], ['topped_up_balance', 'toppedUp']]) {
      const parsed = amount(entry[source])
      if (parsed !== null) balance[target] = parsed
    }
    return Object.keys(balance).length > 1 ? [balance] : []
  })
  if (isAvailable === null && balances.length === 0) throw new Error('balance-unavailable')
  return { isAvailable, balances }
}

class DeepSeekAccountService {
  constructor(options) {
    this.storagePath = options.storagePath
    this.safeStorage = options.safeStorage
    this.fetch = options.fetch || globalThis.fetch
    this.now = options.now || Date.now
    this.encryptedKey = ''
    this.cached = null
    this.status = 'idle'
    this.error = ''
    this.inFlight = null
    try {
      const saved = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      if (typeof saved?.encryptedKey === 'string' && saved.encryptedKey.length <= 8192) this.encryptedKey = saved.encryptedKey
    } catch { /* no saved key */ }
  }

  snapshot() {
    return { configured: Boolean(this.encryptedKey), status: this.status, error: this.error,
      updatedAt: this.cached?.at || null, isAvailable: this.cached?.isAvailable ?? null,
      balances: this.cached?.balances || [] }
  }

  saveKey(value) {
    if (typeof value !== 'string' || value.trim().length < 8 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('LOCAL_DEEPSEEK_KEY_INVALID')
    }
    if (!this.safeStorage?.isEncryptionAvailable?.()) throw new Error('LOCAL_DEEPSEEK_ENCRYPTION_UNAVAILABLE')
    const key = value.trim()
    let encryptedKey
    try {
      const encrypted = this.safeStorage.encryptString(key)
      if (!Buffer.isBuffer(encrypted) || !encrypted.length || this.safeStorage.decryptString(encrypted) !== key) throw new Error('invalid encryption')
      encryptedKey = encrypted.toString('base64')
    } catch { throw new Error('LOCAL_DEEPSEEK_ENCRYPTION_FAILED') }
    atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, encryptedKey }))
    this.encryptedKey = encryptedKey
    this.cached = null
    this.status = 'idle'
    this.error = ''
    return this.snapshot()
  }

  removeKey() {
    try { fs.rmSync(this.storagePath, { force: true }) } catch { throw new Error('LOCAL_DEEPSEEK_STORAGE_FAILED') }
    this.encryptedKey = ''
    this.cached = null
    this.status = 'idle'
    this.error = ''
    return this.snapshot()
  }

  decryptKey() {
    if (!this.encryptedKey || !this.safeStorage?.isEncryptionAvailable?.()) throw new Error('LOCAL_DEEPSEEK_CREDENTIAL_UNAVAILABLE')
    try {
      const encrypted = Buffer.from(this.encryptedKey, 'base64')
      if (!encrypted.length || encrypted.toString('base64') !== this.encryptedKey) throw new Error('invalid ciphertext')
      const key = this.safeStorage.decryptString(encrypted)
      if (typeof key !== 'string' || key.length < 8 || key.length > 512) throw new Error('invalid key')
      return key
    } catch { throw new Error('LOCAL_DEEPSEEK_CREDENTIAL_UNAVAILABLE') }
  }

  refresh() {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.fetchBalance().finally(() => { this.inFlight = null })
    return this.inFlight
  }

  async fetchBalance() {
    if (!this.encryptedKey) return this.snapshot()
    this.status = 'loading'; this.error = ''
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await this.fetch(BALANCE_URL, { method: 'GET', headers: { Authorization: `Bearer ${this.decryptKey()}` }, signal: controller.signal })
      const text = await response.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('invalid-response')
      let payload
      try { payload = JSON.parse(text) } catch { throw new Error('invalid-response') }
      if (response.status === 401 || response.status === 403) throw new Error('unauthorized')
      if (!response.ok) throw new Error('unavailable')
      this.cached = { ...normalizeBalance(payload), at: this.now() }
      this.status = 'ready'; this.error = ''
    } catch (error) {
      this.status = this.cached ? 'stale' : 'error'
      this.error = error.name === 'AbortError' ? 'timeout' : ['unauthorized', 'timeout'].includes(error.message) ? error.message : 'unavailable'
    } finally { clearTimeout(timer) }
    return this.snapshot()
  }
}

module.exports = { DeepSeekAccountService, BALANCE_URL, USAGE_URL, normalizeBalance }
