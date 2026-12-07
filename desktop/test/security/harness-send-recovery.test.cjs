const test = require('node:test')
const assert = require('node:assert/strict')
const { registerDesktopIpc } = require('../../src/shell/main-ipc.cjs')

test('linked Harness refresh and send wait for local readiness before native preflight', async () => {
  const handlers = new Map(), calls = []
  let ready = false, busy = false, startupError = false
  const workspace = { sendMessage: async () => { calls.push('send'); return {} } }
  const service = { linked: id => id === 'linked', refresh: async () => {
    calls.push('refresh'); assert.equal(ready, true); return { linked: true, running: busy }
  } }
  registerDesktopIpc({ registerTrustedHandle: (name, handler) => handlers.set(name, handler),
    getWorkspace: () => workspace, getHarnessSessions: () => service,
    ensureHarnessReady: async () => { calls.push('ready'); if (startupError) throw Error('HARNESS_START_TIMEOUT'); ready = true },
    normalizeWorkspaceProtocol: input => input,
  })
  await handlers.get('local-harness-sessions:refresh')('linked')
  assert.deepEqual(calls, ['ready', 'refresh'])
  calls.length = 0; ready = false
  const input = { groupId: 'linked', targetKinds: ['deepseek-harness'], text: 'Synthetic request' }
  await handlers.get('local-workspace:send')(input)
  assert.deepEqual(calls, ['ready', 'refresh', 'send'])
  calls.length = 0; startupError = true
  await assert.rejects(handlers.get('local-workspace:send')(input), /HARNESS_START_TIMEOUT/)
  assert.deepEqual(calls, ['ready'])
  calls.length = 0; startupError = false; busy = true
  await assert.rejects(handlers.get('local-workspace:send')(input), /LOCAL_HARNESS_BUSY/)
  assert.deepEqual(calls, ['ready', 'refresh'])
  calls.length = 0
  await handlers.get('local-workspace:send')({ ...input, groupId: 'ordinary' })
  assert.deepEqual(calls, ['send'])
})
