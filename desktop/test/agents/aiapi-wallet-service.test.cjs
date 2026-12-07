const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { AiapiWalletService, API_URL, STATUS_URL, WALLET_URL, readUsage, readCurrency, readAccount, moneyUsage } = require('../../src/agents/aiapi-wallet-service.cjs')
const { registerAiapiWalletIpc } = require('../../src/shell/main-ipc.cjs')

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiapi-wallet-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`encrypted:${value}`),
    decryptString: value => String(value).replace(/^encrypted:/, ''),
  }
  const service = new AiapiWalletService({ storagePath: path.join(directory, 'credential.json'), safeStorage, now: () => 123, ...options })
  return { service, safeStorage, storagePath: path.join(directory, 'credential.json') }
}

test('encrypts the key at rest and returns only whitelisted token usage', async t => {
  let request
  const { service, storagePath } = fixture(t, { fetch: async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({ success: true, data: { used_quota: 1200, quota: 5000, remain_quota: 3800, key: 'synthetic-private-field' } }), { status: 200 })
  } })
  const saved = service.saveKey('synthetic-api-key')
  assert.equal(saved.configured, true)
  assert.equal(JSON.stringify(saved).includes('synthetic-api-key'), false)
  const disk = fs.readFileSync(storagePath, 'utf8')
  assert.equal(disk.includes('synthetic-api-key'), false)
  assert.equal(Buffer.from(JSON.parse(disk).encryptedKey, 'base64').toString(), 'encrypted:synthetic-api-key')
  assert.deepEqual(await service.refresh(), { configured: true, status: 'ready', error: '', updatedAt: 123, usage: { used: 1200, limit: 5000, remaining: 3800 }, tokenMoney: null, account: null, accountStatus: 'disconnected' })
  assert.equal(request.url, API_URL)
  assert.equal(request.options.headers.Authorization, 'Bearer synthetic-api-key')
  assert.equal(JSON.stringify(service.snapshot()).includes('synthetic-private-field'), false)
})

test('rejects unknown shapes rather than inventing a zero balance or usage value', () => {
  assert.throws(() => readUsage({ success: true, data: { balance: 999 } }), /usage-unavailable/)
  assert.throws(() => readUsage({ success: true, data: { used_quota: null, quota: '', remain_quota: false } }), /usage-unavailable/)
})

test('reads total usage fields and omits misleading limits for unlimited tokens', async t => {
  assert.deepEqual(readUsage({ code: true, data: { total_used: 12, total_granted: 100, total_available: 88, unlimited_quota: false } }),
    { used: 12, limit: 100, remaining: 88 })
  const { service } = fixture(t, { fetch: async () => new Response(JSON.stringify({ code: true, data: {
    total_used: 120, total_granted: 100, total_available: -20, unlimited_quota: true, token_name: 'private-token-name',
  } }), { status: 200 }) })
  service.saveKey('synthetic-api-key')
  const result = await service.refresh()
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.usage, { unlimited: true, used: 120 })
  assert.equal(JSON.stringify(result).includes('private-token-name'), false)
})

test('rejects an unsuccessful code envelope even if it includes usage fields', async t => {
  const { service } = fixture(t, { fetch: async () => new Response(JSON.stringify({ code: false, data: { total_used: 12 } }), { status: 200 }) })
  service.saveKey('synthetic-api-key')
  const result = await service.refresh()
  assert.equal(result.status, 'error')
  assert.equal(result.usage, null)
})

test('keeps last usage on authorization failure and removes only the encrypted local credential', async t => {
  let response = new Response(JSON.stringify({ data: { used_quota: 55 } }), { status: 200 })
  const { service, storagePath } = fixture(t, { fetch: async () => response.clone() })
  service.saveKey('synthetic-api-key')
  await service.refresh()
  response = new Response(JSON.stringify({ message: 'Invalid token', success: false }), { status: 401 })
  const failed = await service.refresh()
  assert.equal(failed.status, 'stale')
  assert.equal(failed.error, 'unauthorized')
  assert.equal(failed.usage.used, 55)
  assert.equal(service.removeKey().configured, false)
  assert.equal(fs.existsSync(storagePath), false)
})

test('requires encryption and validates keys before writing', t => {
  const { service } = fixture(t, { safeStorage: { isEncryptionAvailable: () => false } })
  assert.throws(() => service.saveKey('short'), /LOCAL_AIAPI_KEY_INVALID/)
  assert.throws(() => service.saveKey('synthetic-api-key'), /LOCAL_AIAPI_ENCRYPTION_UNAVAILABLE/)
})

test('IPC validates arguments and opens only the fixed official wallet URL', async () => {
  const handlers = new Map()
  const calls = []
  const service = { snapshot: () => ({ configured: false }), refresh: async () => ({}), saveKey: key => ({ key }), removeKey: () => ({}) }
  registerAiapiWalletIpc({ registerTrustedHandle: (name, handler) => handlers.set(name, handler), getAiapiWallet: () => service, openExternalUrl: url => { calls.push(url); return true } })
  assert.equal((await handlers.get('local-aiapi-wallet:get')()).configured, false)
  assert.throws(() => handlers.get('local-aiapi-wallet:save-key')(), /LOCAL_AIAPI_KEY_INVALID/)
  assert.throws(() => handlers.get('local-aiapi-wallet:open')('https://attacker.example'), /LOCAL_AIAPI_REQUEST_INVALID/)
  assert.equal(await handlers.get('local-aiapi-wallet:open')(), true)
  assert.deepEqual(calls, [WALLET_URL])
  assert.throws(() => handlers.get('local-aiapi-wallet:connect-account')({ url: 'https://attacker.example' }), /LOCAL_AIAPI_REQUEST_INVALID/)
  assert.throws(() => handlers.get('local-aiapi-wallet:disconnect-account')('other'), /LOCAL_AIAPI_REQUEST_INVALID/)
})

test('uses the site currency scale and separates account totals from a single unlimited key', async t => {
  const { service } = fixture(t, { accountSession: { userId: 42, read: async () => ({ quota: 66230000, used_quota: 742770000, request_count: 10400 }) },
    fetch: async url => new Response(JSON.stringify(url === STATUS_URL ? { success: true, data: { quota_per_unit: 500000, quota_display_type: 'USD', usd_exchange_rate: 7.3 } }
      : { data: { total_used: 200461356, unlimited_quota: true } })) })
  service.saveKey('synthetic-api-key')
  const value = await service.refresh()
  assert.equal(value.account.currency, 'USD')
  assert.equal(value.account.balance, 132.46)
  assert.equal(value.account.used, 1485.54)
  assert.equal(value.account.requests, 10400)
  assert.equal(value.tokenMoney.used, 400.922712)
  assert.equal(value.tokenMoney.remaining, undefined)
  assert.equal(value.accountStatus, 'ready')
})

test('does not invent an exchange rate or treat API Key quota as wallet balance', () => {
  assert.throws(() => readCurrency({ success: true, data: {} }), /currency-unavailable/)
  assert.throws(() => readCurrency({ success: true, data: { quota_per_unit: 0 } }), /currency-unavailable/)
  assert.equal(moneyUsage({ used: 100 }, null), null)
  assert.throws(() => readAccount({ balance: 100 }, { quotaPerUnit: 500000 }), /account-unavailable/)
  const conversion = readCurrency({ success: true, data: { quota_per_unit: 500000, quota_display_type: 'CNY', usd_exchange_rate: 7.3 } })
  assert.equal(moneyUsage({ used: 500000 }, conversion).used, 1)
})

test('account sync works without an API Key and disconnect clears only that session', async t => {
  let connected = true
  const accountSession = { userId: 42, read: async () => connected ? { quota: 500000, used_quota: 0, request_count: 0 } : null,
    connect: async () => true, disconnect: async () => { connected = false; accountSession.userId = 0 } }
  const { service } = fixture(t, { accountSession, fetch: async () => new Response(JSON.stringify({ success: true, data: { quota_per_unit: 500000, usd_exchange_rate: 1 } })) })
  assert.equal(service.snapshot().accountStatus, 'pending')
  assert.equal(await service.connectAccount(), true)
  assert.equal((await service.refresh()).account.balance, 1)
  assert.equal((await service.disconnectAccount()).account, null)
  assert.equal(service.snapshot().accountStatus, 'disconnected')
})

test('invalid account values do not block independent API Key usage refresh', async t => {
  const { service } = fixture(t, { accountSession: { userId: 42, read: async () => ({ quota: 'invalid' }) },
    fetch: async url => new Response(JSON.stringify(url === STATUS_URL ? { success: true, data: { quota_per_unit: 500000, usd_exchange_rate: 1 } } : { data: { total_used: 500000 } })) })
  service.saveKey('synthetic-api-key')
  const value = await service.refresh()
  assert.equal(value.account, null)
  assert.equal(value.accountStatus, 'login-required')
  assert.equal(value.status, 'ready')
  assert.equal(value.tokenMoney.used, 1)
})
