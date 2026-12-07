const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { DeepSeekAccountService, BALANCE_URL, USAGE_URL, normalizeBalance } = require('../../src/agents/deepseek-account-service.cjs')
const { registerDeepSeekAccountIpc } = require('../../src/shell/main-ipc.cjs')

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-account-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`encrypted:${value}`),
    decryptString: value => String(value).replace(/^encrypted:/, ''),
  }
  const storagePath = path.join(directory, 'credential.json')
  const service = new DeepSeekAccountService({ storagePath, safeStorage, now: () => 123, ...options })
  return { service, storagePath }
}

test('encrypts API key at rest and returns only documented balance fields', async t => {
  let request
  const { service, storagePath } = fixture(t, { fetch: async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify({ is_available: true, balance_infos: [
      { currency: 'CNY', total_balance: '16.21', granted_balance: '1.00', topped_up_balance: '15.21', private_field: 'private' },
      { currency: 'EUR', total_balance: '99.00' },
    ] }), { status: 200 })
  } })
  const saved = service.saveKey('synthetic-deepseek-key')
  assert.equal(saved.configured, true)
  assert.equal(JSON.stringify(saved).includes('synthetic-deepseek-key'), false)
  const disk = fs.readFileSync(storagePath, 'utf8')
  assert.equal(disk.includes('synthetic-deepseek-key'), false)
  assert.equal(Buffer.from(JSON.parse(disk).encryptedKey, 'base64').toString(), 'encrypted:synthetic-deepseek-key')
  assert.deepEqual(await service.refresh(), { configured: true, status: 'ready', error: '', updatedAt: 123,
    isAvailable: true, balances: [{ currency: 'CNY', total: 16.21, granted: 1, toppedUp: 15.21 }] })
  assert.equal(request.url, BALANCE_URL)
  assert.equal(request.options.headers.Authorization, 'Bearer synthetic-deepseek-key')
})

test('preserves meaningful zeroes and rejects unknown or malformed balance shapes', () => {
  assert.deepEqual(normalizeBalance({ is_available: false, balance_infos: [{ currency: 'USD', total_balance: '0.00' }] }),
    { isAvailable: false, balances: [{ currency: 'USD', total: 0 }] })
  assert.throws(() => normalizeBalance({ balance_infos: [{ currency: 'EUR', total_balance: '99.00' }] }), /balance-unavailable/)
  assert.throws(() => normalizeBalance({ is_available: null, balance_infos: [{ currency: 'CNY', total_balance: 'NaN' }] }), /balance-unavailable/)
})

test('keeps cached balance on authentication failure and removes the encrypted credential', async t => {
  let response = new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '4.50' }] }), { status: 200 })
  const { service, storagePath } = fixture(t, { fetch: async () => response })
  service.saveKey('synthetic-deepseek-key')
  await service.refresh()
  response = new Response(JSON.stringify({ error: { code: 'invalid_request_error' } }), { status: 401 })
  const failed = await service.refresh()
  assert.equal(failed.status, 'stale')
  assert.equal(failed.error, 'unauthorized')
  assert.equal(failed.balances[0].total, 4.5)
  assert.equal(service.removeKey().configured, false)
  assert.equal(fs.existsSync(storagePath), false)
})

test('requires encryption before saving an API key', t => {
  const { service } = fixture(t, { safeStorage: { isEncryptionAvailable: () => false } })
  assert.throws(() => service.saveKey('short'), /LOCAL_DEEPSEEK_KEY_INVALID/)
  assert.throws(() => service.saveKey('synthetic-deepseek-key'), /LOCAL_DEEPSEEK_ENCRYPTION_UNAVAILABLE/)
})

test('IPC validates request shape and exposes only the fixed official usage page', async () => {
  const handlers = new Map()
  const opened = []
  const service = { snapshot: () => ({ configured: false }), refresh: async () => ({}), saveKey: key => ({ key }), removeKey: () => ({}) }
  registerDeepSeekAccountIpc({ registerTrustedHandle: (name, callback) => handlers.set(name, callback),
    getDeepSeekAccount: () => service, openExternalUrl: url => { opened.push(url); return true } })
  assert.equal((await handlers.get('local-deepseek-account:get')()).configured, false)
  assert.throws(() => handlers.get('local-deepseek-account:save-key')(), /LOCAL_DEEPSEEK_KEY_INVALID/)
  assert.throws(() => handlers.get('local-deepseek-account:open-usage')('https://attacker.example'), /LOCAL_DEEPSEEK_REQUEST_INVALID/)
  assert.equal(await handlers.get('local-deepseek-account:open-usage')(), true)
  assert.deepEqual(opened, [USAGE_URL])
})
