const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { CodexRelayProfile } = require('../../src/agents/codex-relay-profile.cjs')
const { CodexAccountService } = require('../../src/agents/codex-account-service.cjs')

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-relay-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const directory = path.join(home, 'relay', 'codex-home')
  const sessions = path.join(directory, 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  fs.writeFileSync(path.join(directory, 'config.toml'), 'model_provider="relay"\n[model_providers.relay]\nenv_key="RELAY_TOKEN"\n')
  fs.writeFileSync(path.join(sessions, 'test.jsonl'), JSON.stringify({ type: 'session_meta', payload: { cli_version: '0.162.0-alpha.2' } })+'\n')
  const executable = path.join(home, '.vscode', 'extensions', 'openai.chatgpt-test', 'bin', 'windows-x86_64', 'codex.exe')
  fs.mkdirSync(path.dirname(executable), { recursive: true }); fs.writeFileSync(executable, '')
  const calls = []
  const profile = new CodexRelayProfile({ home, storagePath: path.join(home, 'app', 'codex-relay.json'), executeFn: async (exe, args, options) => {
    calls.push({ exe, args, options })
    return { stdout: args[0] === '--version' ? 'codex-cli 0.162.0-alpha.2\n' : 'synthetic-encrypted-credential' }
  } })
  return { home, directory, executable, profile, calls }
}

test('selected relay prefers the original version and follows compatible VS Code updates after removal', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t)
  await f.profile.select(f.directory)
  assert.equal((await f.profile.runtime()).executable, f.executable)
  assert.equal(f.profile.configured().directory, f.directory)
  assert.deepEqual(JSON.parse(fs.readFileSync(f.profile.storagePath)), { version: 1, directory: f.directory })
  const next = new CodexRelayProfile({ home: f.home, storagePath: f.profile.storagePath, executeFn: async () => ({ stdout: 'codex-cli 0.174.0\n' }) })
  assert.equal((await next.runtime()).version, '0.174.0')
  const unsupported = new CodexRelayProfile({ home: f.home, storagePath: f.profile.storagePath, executeFn: async () => ({ stdout: 'codex-cli 0.150.0\n' }) })
  await assert.rejects(unsupported.runtime(), /RUNTIME_UNAVAILABLE/)
})

test('DPAPI credential is read at execution and never written to the binding or passed in argv', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t)
  await f.profile.select(f.directory)
  fs.writeFileSync(path.join(f.directory, '..', 'key.dpapi'), 'encrypted-test')
  const env = await f.profile.environment({ source: 'relay', directory: f.directory, credentialKey: 'RELAY_TOKEN' }, {})
  assert.equal(env.RELAY_TOKEN, 'synthetic-encrypted-credential')
  assert.doesNotMatch(JSON.stringify(f.calls), /synthetic-encrypted-credential/)
  assert.doesNotMatch(fs.readFileSync(f.profile.storagePath, 'utf8'), /credential|TOKEN|encrypted/)
})

test('relay authentication failures are explicit and do not supply unrelated account credentials', async t => {
  const f = fixture(t)
  await assert.rejects(f.profile.environment({ source: 'relay', directory: f.directory, credentialKey: 'RELAY_TOKEN' }, { OPENAI_API_KEY: 'wrong' }), /CREDENTIAL_UNAVAILABLE/)
})

test('an explicit relay profile overrides inherited account home without altering account settings', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.home, '.codex'))
  fs.writeFileSync(path.join(f.home, '.codex', 'config.toml'), 'model_provider="openai"')
  await f.profile.select(f.directory)
  const service = new CodexAccountService({ home: f.home, storagePath: path.join(f.home, 'app', 'codex-accounts.json'), relayProfiles: f.profile,
    getEnvironment: async () => ({ CODEX_HOME: path.join(f.home, '.codex'), RELAY_TOKEN: 'native-key' }), getAgent: async () => ({ executable: 'account-codex' }) })
  service.refresh = async () => service.snapshot()
  await service.setMode('relay')
  const runtimes = await service.sessionRuntimes()
  assert.equal(runtimes[0].source, 'relay')
  assert.equal(runtimes[0].home, f.directory)
  assert.ok(runtimes[0].sqliteHome.startsWith(path.join(f.home, 'app')))
  await service.run({ kind: 'codex' }, 'test', f.home, {}, async (agent, prompt, cwd, options) => {
    assert.equal(agent.executable, f.executable)
    assert.equal(options.env.RELAY_TOKEN, 'native-key')
    assert.equal(options.env.CODEX_HOME, f.directory)
    assert.equal(options.env.OPENAI_API_KEY, undefined)
    return { text: 'done', sessionRef: 'native' }
  })
  await service.setMode('account')
  assert.equal(await service.sessionRuntimes(), null)
  assert.equal(fs.readFileSync(path.join(f.home, '.codex', 'config.toml'), 'utf8'), 'model_provider="openai"')
  service.isSessionRunning = () => true
  await assert.rejects(service.setMode('relay'), /MODE_BUSY/)
})
