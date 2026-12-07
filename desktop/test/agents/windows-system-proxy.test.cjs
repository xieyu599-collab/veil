const assert = require('node:assert/strict')
const test = require('node:test')
const { windowsProxyEnvironment, resolveWindowsProxyEnvironment } = require('../../src/agents/windows-system-proxy.cjs')
const { resolveNativeShellEnvironment } = require('../../src/agents/local-agent-readiness.cjs')
const { profileEnvironment } = require('../../src/agents/codex-account-service.cjs')
const { childEnvironment } = require('../../src/agents/cli/cli-process-support.cjs')

test('enabled shared Windows proxy supplies both protocols and local bypass', () => {
  assert.deepEqual(windowsProxyEnvironment({ enabled: 1, server: '127.0.0.1:7890',
    bypass: '*.example.test;intranet;<local>;10.*' }), {
    HTTP_PROXY: 'http://127.0.0.1:7890/', HTTPS_PROXY: 'http://127.0.0.1:7890/',
    NO_PROXY: 'localhost,127.0.0.1,::1,.example.test,intranet',
  })
})

test('protocol routes stay distinct and unsupported routes are omitted', () => {
  assert.deepEqual(windowsProxyEnvironment({ enabled: 1, server: 'http=one.test:80;https=https://two.test:443;socks=other.test:9000' }), {
    HTTP_PROXY: 'http://one.test/', HTTPS_PROXY: 'https://two.test/', NO_PROXY: 'localhost,127.0.0.1,::1',
  })
  assert.equal(windowsProxyEnvironment({ enabled: 1, server: 'http=one.test:80' }).HTTPS_PROXY, undefined)
  for (const server of ['socks=host:9', 'http://user:secret@host:8', 'http://host:8/path', 'invalid:port']) {
    assert.deepEqual(windowsProxyEnvironment({ enabled: 1, server }), {})
  }
  assert.deepEqual(windowsProxyEnvironment({ enabled: 0, server: 'host:8' }), {})
  assert.equal(windowsProxyEnvironment({ enabled: 1, server: 'host:8', bypass: '*' }).NO_PROXY,
    'localhost,127.0.0.1,::1,*')
})

test('explicit proxy variables including empty values skip registry reads', async () => {
  for (const key of ['HTTP_PROXY', 'https_proxy', 'All_Proxy']) {
    const result = await resolveWindowsProxyEnvironment({ [key]: '' }, {
      execFileFn() { assert.fail('explicit proxy must win') },
    })
    assert.deepEqual(result, {})
  }
})

test('Windows native environment inherits system proxy and preserves explicit bypass', async () => {
  const result = await resolveNativeShellEnvironment({ platform: 'win32', env: { PATH: 'C:\\bin', no_proxy: 'custom.test' },
    execFileFn: async (file, args, options) => {
      assert.match(file, /powershell\.exe$/)
      assert.ok(args.includes('-NoProfile'))
      assert.equal(options.windowsHide, true)
      assert.equal(options.timeout, 3000)
      return { stdout: JSON.stringify({ enabled: 1, server: 'localhost:7890' }) }
    },
  })
  assert.equal(result.env.HTTPS_PROXY, 'http://localhost:7890/')
  assert.equal(result.env.NO_PROXY, 'custom.test')
  assert.equal(result.env.PATH, 'C:\\bin')
  const profileEnv = profileEnvironment({ directory: 'C:\\test-codex', source: 'account' }, result.env)
  const childEnv = childEnvironment({ kind: 'codex', executable: 'C:\\bin\\codex.exe' }, 'C:\\work',
    { env: profileEnv }, 'win32')
  assert.equal(childEnv.HTTPS_PROXY, result.env.HTTPS_PROXY)
  assert.equal(childEnv.NO_PROXY, 'custom.test')
})

test('registry errors and malformed output safely use the existing environment', async () => {
  for (const execFileFn of [async () => { throw new Error('unavailable') }, async () => ({ stdout: 'invalid' })]) {
    const result = await resolveNativeShellEnvironment({ platform: 'win32', env: { PATH: 'C:\\bin' }, execFileFn })
    assert.deepEqual(result, { env: { PATH: 'C:\\bin' }, source: 'process' })
  }
})
