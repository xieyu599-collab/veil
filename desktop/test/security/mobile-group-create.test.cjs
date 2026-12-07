const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { VeilMobileService } = require('../../src/remote/mobile-service.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture } = require('../support/local-workspace-test-helpers.cjs')

async function setup(t, all = true) {
  const f = fixture(), workspace = new LocalWorkspace(f.options)
  await workspace.refreshAgents()
  const context = workspace.createGroup({ name: 'Work project', agentKinds: ['codex'], workdir: f.directory, allowWrite: true })
  const storagePath = path.join(f.directory, 'mobile.json')
  const service = new VeilMobileService({ storagePath, getWorkspace: () => workspace, port: 0 })
  await service.configure(all ? { enabled: true, accessMode: 'all' } : { enabled: true, groupIds: [context.id] })
  const { token } = service.pair({ code: service.beginPairing().code, name: 'Phone' })
  const device = service.authorize(token)
  t.after(async () => { await service.close(); fs.rmSync(f.directory, { recursive: true, force: true }) })
  return { ...f, workspace, service, device, context, token, storagePath }
}
test('group options are narrow DTOs; group creation persists on desktop without granting write access or starting execution', async t => {
  const f = await setup(t)
  const options = f.service.groupOptions(f.device)
  assert(options.canCreate); assert(options.agents.some(agent => agent.kind === 'codex' && agent.available))
  assert(!JSON.stringify(options).includes('executable')); assert(!JSON.stringify(options).includes(f.directory.replaceAll('\\', '\\\\')))
  const result = f.service.createGroup(f.device, { requestId: 'create-1', agentKinds: ['codex', 'hermes'], contextGroupId: f.context.id, name: 'Review team' })
  assert.equal(result.created, true); assert.equal(result.group.conversationType, 'group')
  assert.deepEqual(result.group.agentKinds, ['codex', 'hermes'])
  const group = f.workspace.getGroup(result.group.id)
  assert.equal(group.workdir, f.directory); assert.equal(group.allowWrite, false); assert(!group.codexFullAccess)
  assert.equal(f.calls.length, 0)
  assert(!JSON.stringify(result).includes('mobileCreation')); assert(!JSON.stringify(result).includes(f.token))
})
test('lost response, concurrent retries and full workspace/service restart create exactly one group', async t => {
  const f = await setup(t), input = { requestId: 'same', agentKinds: ['codex', 'hermes'] }
  const first = f.service.createGroup(f.device, input)
  const results = await Promise.all(Array.from({ length: 5 }, async () => f.service.createGroup(f.device, input)))
  assert(results.every(result => !result.created && result.group.id === first.group.id))
  assert.equal(f.workspace.state.groups.length, 2)
  const workspace = new LocalWorkspace(f.options); await workspace.refreshAgents()
  const service = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => workspace, port: 0 })
  const recovered = service.createGroup(service.authorize(f.token), input)
  assert.equal(recovered.created, false); assert.equal(recovered.group.id, first.group.id)
  assert.equal(workspace.state.groups.length, 2)
  assert.throws(() => service.createGroup(service.authorize(f.token), { ...input, agentKinds: ['codex'] }), { code: 'request-conflict' })
})
test('partial scopes, stale devices, unknown agents and remote permission/path fields cannot create groups', async t => {
  const limited = await setup(t, false), input = { requestId: 'create', agentKinds: ['codex'] }
  assert.equal(limited.service.groupOptions(limited.device).canCreate, false)
  assert.throws(() => limited.service.createGroup(limited.device, input), { code: 'full-access-required' })
  const f = await setup(t)
  for (const patch of [{ allowWrite: true }, { workdir: 'C:/' }, { agentPermissionModes: { codex: 'full-access' } }, { agentKinds: [] }, { agentKinds: ['codex', 'codex'] }, { agentKinds: ['../../bad'] }]) {
    assert.throws(() => f.service.createGroup(f.device, { ...input, ...patch }), { code: 'invalid-group' })
  }
  assert.throws(() => f.service.createGroup(f.device, { ...input, agentKinds: ['missing'] }), { code: 'agent-unavailable' })
  assert.throws(() => f.service.createGroup(f.device, { ...input, contextGroupId: 'missing' }), { code: 'conversation-unavailable' })
  f.service.revoke(f.device.id)
  assert.throws(() => f.service.createGroup(f.device, input), { code: 'device-required' })
})
test('workspace save failure rolls creation back and retry does not leave a ghost group', async t => {
  const f = await setup(t), save = f.workspace.conversations.save
  f.workspace.conversations.save = () => { throw new Error('disk-failed') }
  const input = { requestId: 'save-fail', agentKinds: ['codex'] }
  assert.throws(() => f.service.createGroup(f.device, input), /disk-failed/)
  assert.equal(f.workspace.state.groups.length, 1)
  f.workspace.conversations.save = save
  assert.equal(f.service.createGroup(f.device, input).created, true)
  assert.equal(f.service.createGroup(f.device, input).created, false)
})
