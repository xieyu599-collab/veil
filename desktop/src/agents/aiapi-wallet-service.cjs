const fs = require('node:fs')
const { EventEmitter } = require('node:events')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')

const API_URL = 'https://aiapi.market/api/usage/token/'
const STATUS_URL = 'https://aiapi.market/api/status'
const WALLET_URL = 'https://aiapi.market/wallet'
const MAX_RESPONSE_BYTES = 256 * 1024

function readUsage(payload) {
  const value = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const numeric = input => (typeof input === 'number' || (typeof input === 'string' && input.trim() !== ''))
    && Number.isFinite(Number(input)) && Number(input) >= 0 ? Number(input) : null
  const used = numeric(value?.used_quota) ?? numeric(value?.total_used)
  const unlimited = value?.unlimited_quota === true
  const limit = unlimited ? null : numeric(value?.quota) ?? numeric(value?.total_granted)
  const remaining = unlimited ? null : numeric(value?.remain_quota) ?? numeric(value?.total_available)
  const usage = {}
  if (unlimited) usage.unlimited = true
  if (used !== null) usage.used = used
  if (limit !== null) usage.limit = limit
  if (remaining !== null) usage.remaining = remaining
  if (!Object.keys(usage).length) throw new Error('usage-unavailable')
  return usage
}

function readCurrency(payload) {
  const data = payload?.data
  const quotaPerUnit = Number(data?.quota_per_unit)
  const currency = 'USD'
  const rate = 1
  if (payload?.success !== true || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0 || !Number.isFinite(rate) || rate <= 0) throw new Error('currency-unavailable')
  return { quotaPerUnit, currency, rate }
}
function moneyUsage(usage, conversion) {
  if (!usage || !conversion) return null
  return { ...Object.fromEntries(['used', 'remaining', 'limit'].filter(key => usage[key] != null).map(key => [key, usage[key] / conversion.quotaPerUnit * conversion.rate])),
    ...(usage.unlimited ? { unlimited: true } : {}), currency: conversion.currency }
}
function readAccount(data, conversion) {
  const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
  if (!conversion || !numeric(data?.quota) || !numeric(data?.used_quota) || !Number.isSafeInteger(data?.request_count) || data.request_count < 0) throw new Error('account-unavailable')
  return { balance: data.quota / conversion.quotaPerUnit * conversion.rate, used: data.used_quota / conversion.quotaPerUnit * conversion.rate,
    requests: data.request_count, currency: conversion.currency }
}

class AiapiWalletService extends EventEmitter {
  constructor(options) {
    super()
    this.storagePath = options.storagePath
    this.safeStorage = options.safeStorage
    this.fetch = options.fetch || globalThis.fetch
    this.now = options.now || Date.now
    this.cached = null
    this.status = 'idle'
    this.error = ''
    this.inFlight = null
    this.accountSession = options.accountSession || null
    this.account = null
    this.accountStatus = this.accountSession?.userId ? 'pending' : 'disconnected'
    this.conversion = null
    this.generation = 0
    this.encryptedKey = ''
    try {
      const saved = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      if (typeof saved?.encryptedKey === 'string' && saved.encryptedKey.length <= 8192) this.encryptedKey = saved.encryptedKey
    } catch { /* no saved key */ }
  }

  configured() { return Boolean(this.encryptedKey) }

  snapshot() {
    return { configured: this.configured(), status: this.status, error: this.error,
      updatedAt: this.cached?.at || null, usage: this.cached?.usage || null,
      tokenMoney: moneyUsage(this.cached?.usage, this.conversion), account: this.account, accountStatus: this.accountStatus }
  }

  publish() { const value = this.snapshot(); this.emit('changed', value); return value }

  encrypt(key) {
    if (!this.safeStorage?.isEncryptionAvailable?.()) throw new Error('LOCAL_AIAPI_ENCRYPTION_UNAVAILABLE')
    try {
      const encrypted = this.safeStorage.encryptString(key)
      if (!Buffer.isBuffer(encrypted) || !encrypted.length || this.safeStorage.decryptString(encrypted) !== key) throw new Error('invalid encryption')
      return encrypted.toString('base64')
    } catch { throw new Error('LOCAL_AIAPI_ENCRYPTION_FAILED') }
  }

  saveKey(value) {
    if (typeof value !== 'string' || value.trim().length < 8 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('LOCAL_AIAPI_KEY_INVALID')
    }
    const key = value.trim()
    const encryptedKey = this.encrypt(key)
    atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, encryptedKey }))
    this.generation++
    this.encryptedKey = encryptedKey
    this.cached = null
    this.status = 'idle'
    this.error = ''
    return this.publish()
  }

  removeKey() {
    this.generation++
    try { fs.rmSync(this.storagePath, { force: true }) } catch { throw new Error('LOCAL_AIAPI_STORAGE_FAILED') }
    this.encryptedKey = ''
    this.cached = null
    this.status = 'idle'
    this.error = ''
    return this.publish()
  }

  decryptKey() {
    if (!this.configured() || !this.safeStorage?.isEncryptionAvailable?.()) throw new Error('LOCAL_AIAPI_CREDENTIAL_UNAVAILABLE')
    try {
      const encrypted = Buffer.from(this.encryptedKey, 'base64')
      if (!encrypted.length || encrypted.toString('base64') !== this.encryptedKey) throw new Error('invalid ciphertext')
      const key = this.safeStorage.decryptString(encrypted)
      if (typeof key !== 'string' || key.length < 8 || key.length > 512) throw new Error('invalid key')
      return key
    } catch { throw new Error('LOCAL_AIAPI_CREDENTIAL_UNAVAILABLE') }
  }

  refresh() {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.fetchUsage().finally(() => { this.inFlight = null })
    return this.inFlight
  }

  async connectAccount() { return await this.accountSession?.connect() === true }
  async disconnectAccount() {
    this.generation++
    await this.accountSession?.disconnect()
    this.account = null; this.accountStatus = 'disconnected'
    return this.publish()
  }

  async fetchUsage() {
    if (!this.configured() && !this.accountSession?.userId) return this.publish()
    const generation = this.generation
    this.status = 'loading'; this.error = ''; this.publish()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const [currency, account] = await Promise.allSettled([
        this.fetch(STATUS_URL, { method: 'GET', signal: controller.signal }).then(async response => {
          const text = await response.text()
          if (!response.ok || text.length > MAX_RESPONSE_BYTES) throw new Error('currency-unavailable')
          return readCurrency(JSON.parse(text))
        }),
        this.accountSession?.read() || Promise.resolve(null),
      ])
      if (generation !== this.generation) return this.snapshot()
      if (currency.status === 'fulfilled') this.conversion = currency.value
      if (account.status === 'fulfilled' && account.value && this.conversion) {
        try {
          this.account = { ...readAccount(account.value, this.conversion), updatedAt: this.now() }
          this.accountStatus = 'ready'
        } catch { this.accountStatus = this.account ? 'stale' : 'login-required' }
      } else if (account.status === 'rejected' || account.value) {
        this.accountStatus = this.account ? 'stale' : 'login-required'
      } else { this.account = null; this.accountStatus = 'disconnected' }
      if (!this.configured()) { this.status = this.account ? 'ready' : 'idle'; return this.publish() }
      const response = await this.fetch(API_URL, { method: 'GET', headers: { Authorization: `Bearer ${this.decryptKey()}` }, signal: controller.signal })
      const text = await response.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('invalid-response')
      let payload
      try { payload = JSON.parse(text) } catch { throw new Error('invalid-response') }
      if (response.status === 401 || response.status === 403) throw new Error('unauthorized')
      if (!response.ok || payload?.success === false || payload?.code === false) throw new Error('unavailable')
      const usage = readUsage(payload)
      if (generation !== this.generation) return this.snapshot()
      this.cached = { usage, at: this.now() }
      this.status = 'ready'; this.error = ''
    } catch (error) {
      if (generation !== this.generation) return this.snapshot()
      this.status = this.cached ? 'stale' : 'error'
      this.error = error.name === 'AbortError' ? 'timeout' : ['unauthorized', 'timeout'].includes(error.message) ? error.message : 'unavailable'
    } finally { clearTimeout(timer) }
    return this.publish()
  }
}

module.exports = { AiapiWalletService, API_URL, STATUS_URL, WALLET_URL, readUsage, readCurrency, readAccount, moneyUsage }
