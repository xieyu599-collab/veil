const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { CodexAccountService } = require('../../src/agents/codex-account-service.cjs')
const { desktopCodexExecutables } = require('../../src/agents/codex-desktop-runtime.cjs')
const { resolveExecutable, detectAgents } = require('../../src/agents/cli/cli-discovery.cjs')

const root = 'C:\\Users\\Test\\AppData\\Local'
const executable = version => path.win32.join(root, 'OpenAI', 'Codex', 'bin', version, 'codex.exe')
const options = {
  platform: 'win32', home: 'C:\\Users\\Test', env: { LOCALAPPDATA: root, PATH: 'C:\\Tools' },
  readdirFn: () => ['old', 'new', 'missing', 'folder'].map(name => ({ name, isDirectory: () => true })),
  statFn: filename => {
    if (filename.includes('missing')) throw new Error('Missing')
    return { isFile: () => !filename.includes('folder'), mtimeMs: filename.includes('new') ? 2 : 1 }
  },
  execFileFn: async () => { throw new Error('Lookup unavailable') },
}

test('model metadata has its own native index while conversations retain the existing index', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-model-index-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const service = new CodexAccountService({ storagePath: path.join(directory, 'accounts.json') })
  const profile = { binding: 'account-binding' }
  const runtime = service.sqliteHome(profile)
  const catalog = service.sqliteHome(profile, 'models')
  assert.equal(runtime, path.join(directory, 'codex-runtime', 'account-binding'))
  assert.equal(catalog, path.join(runtime, 'model-catalog'))
  assert.equal(fs.statSync(catalog).isDirectory(), true)
  assert.equal(service.sqliteHome({ binding: 'other-account' }, 'models').includes('account-binding'), false)
})

test('desktop binaries are ordered by recency and incomplete installations are skipped', () => {
  assert.deepEqual(desktopCodexExecutables(root, options), [executable('new'), executable('old')])
  assert.deepEqual(desktopCodexExecutables(root, { readdirFn() { throw new Error('Absent') } }), [])
})

test('Windows Codex resolution prefers the desktop binary and falls back to PATH when unavailable', async () => {
  const accessFn = async filename => {
    if (![executable('new'), 'C:\\Tools\\codex.EXE'].includes(filename)) throw new Error('Missing')
  }
  assert.equal(await resolveExecutable('codex', { ...options, accessFn }), executable('new'))
  assert.equal(await resolveExecutable('codex', { ...options, readdirFn: () => [], accessFn }), 'C:\\Tools\\codex.EXE')
  assert.equal(await resolveExecutable('codex', { ...options,
    accessFn: async filename => { if (filename !== 'C:\\Tools\\codex.EXE') throw new Error('Missing') },
  }), 'C:\\Tools\\codex.EXE')
})

test('an explicit runtime resolver remains authoritative', async () => {
  const agents = await detectAgents({ ...options,
    resolveExecutableFn: async kind => kind === 'codex' ? 'C:\\Custom\\codex.exe' : null,
    execFileFn: async () => ({ stdout: 'codex-cli 0.167.0-alpha.3.2', stderr: '' }),
    probeAgentCapabilitiesFn: async () => ({ compatibilityState: 'compatible' }),
  })
  assert.equal(agents.find(agent => agent.kind === 'codex').executable, 'C:\\Custom\\codex.exe')
})

test('a desktop binary failing capability checks falls back to the compatible PATH CLI', async () => {
  const agents = await detectAgents({ ...options,
    accessFn: async filename => { if (![executable('new'), 'C:\\Tools\\codex.EXE'].includes(filename)) throw new Error('Missing') },
    execFileFn: async () => ({ stdout: 'codex-cli 0.147.0', stderr: '' }),
    probeAgentCapabilitiesFn: async (_kind, filename) => ({ compatibilityState: filename === executable('new') ? 'incompatible' : 'compatible' }),
  })
  assert.equal(agents.find(agent => agent.kind === 'codex').executable, 'C:\\Tools\\codex.EXE')
})
