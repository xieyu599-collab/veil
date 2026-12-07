const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { VeilMobileService } = require('../../src/remote/mobile-service.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture, deferred } = require('../support/local-workspace-test-helpers.cjs')

async function setup(t, options = {}) {
  const { agentOutcome = 'completed', ...serviceOptions } = options
  const f = fixture()
  const gate = deferred()
  let calls = 0
  f.options.runAgent = async (_agent, _prompt, _dir, context) => {
    calls++
    context.onEvent?.({ type: 'answer_delta', delta: 'live answer', status: 'running' })
    await gate.promise
    return { text: 'final answer', sessionRef: 'mobile-test-session', outcome: agentOutcome }
  }
  const workspace = new LocalWorkspace(f.options)
  await workspace.refreshAgents()
  const group = workspace.createGroup({ conversationType: 'direct', directAgentKind: 'codex', workdir: f.directory, allowWrite: false })
  const other = workspace.createGroup({ conversationType: 'direct', directAgentKind: 'codex', workdir: f.directory })
  const storagePath = path.join(f.directory, 'mobile.json')
  const service = new VeilMobileService({ storagePath, getWorkspace: () => workspace, port: 0, ...serviceOptions })
  await service.configure({ enabled: true, groupIds: [group.id] })
  const pairing = service.beginPairing()
  const { token } = service.pair({ code: pairing.code, name: 'Test phone' })
  const device = service.authorize(token)
  t.after(async () => {
    gate.resolve(); await Promise.allSettled([...service.jobs]); await service.close()
    // Fixture path is owned by this test and verified before recursive cleanup.
    assert(path.basename(path.resolve(f.directory)).startsWith('veil-workspace-'))
    fs.rmSync(f.directory, { recursive: true, force: true })
  })
  return { service, workspace, group, other, token, device, gate, storagePath, calls: () => calls }
}

test('mobile hydrates only an authorized native conversation and keeps its model source pinned', async t => {
  const f = await setup(t)
  const hydrated = []
  f.service.hydrateConversation = async id => { hydrated.push(id) }
  f.service.nativeStatus = () => ({ running: true })
  const base = 'http://127.0.0.1:' + f.service.port
  const headers = { authorization: 'Bearer ' + f.token }
  assert.equal((await fetch(base + '/v1/snapshot?groupId=' + f.other.id, { headers })).status, 403)
  assert.equal(hydrated.length, 0)
  const result = await (await fetch(base + '/v1/snapshot?groupId=' + f.group.id, { headers })).json()
  assert.equal(result.running, true)
  assert.deepEqual(hydrated, [f.group.id])
  assert.equal(f.service.list(f.device).items[0].running, true)
  f.service.tools.getModels = () => ({})
  f.service.tools.boundModelSource = () => 'relay'
  assert.equal(f.service.tools.modelQuery(f.device, { groupId: f.group.id, kind: 'codex', source: 'account' }).source, 'relay')
  assert.throws(() => f.service.tools.modelQuery(f.device, { groupId: f.group.id, kind: 'codex', source: 'account', modelId: '', effort: '', inherit: false }, true), { code: 'invalid-model-settings' })
})

test('mobile public progress preserves safe fields in live events and snapshots, never raw traces', async t => {
  const f = await setup(t)
  const input = { id: 'progress-1', type: 'commentary', status: 'completed', summary: 'Checking project; token=secret123',
    title: 'Progress', detail: 'Read C:\\private\\notes.txt', raw: 'private-reasoning-body', executable: 'hidden-cli',
    groupId: f.group.id, runId: 'run', agentRunId: 'agent', seq: 7 }
  f.workspace.emit('run-event', input)
  const live = f.service.events.at(-1).event.event
  assert.equal(live.id, input.id)
  assert.equal(live.title, 'Progress')
  assert.match(live.summary, /Checking project/)
  assert(!JSON.stringify(live).includes('secret123'))
  assert(!JSON.stringify(live).includes('private-reasoning-body'))
  assert(!JSON.stringify(live).includes('hidden-cli'))
  assert(!JSON.stringify(live).includes('notes.txt'))
  const original = f.workspace.snapshot.bind(f.workspace)
  f.workspace.snapshot = () => ({ ...original(), runs: [{ runId: 'run', groupId: f.group.id, agentRuns: [{
    agentRunId: 'agent', kind: 'codex', output: '', eventCursor: 7, events: [input, { type: 'answer_delta', delta: 'not duplicated' }],
  }] }] })
  const events = f.service.snapshot(f.device, f.group.id).runs[0].agents[0].events
  assert.equal(events.length, 1)
  assert.deepEqual(events[0], live)
  f.workspace.snapshot = () => ({ ...original(), runs: [], messages: Array.from({ length: 4 }, (_, index) => ({
    id: 'message-' + index, groupId: f.group.id, role: 'agent', content: 'Final answer',
    trace: { runId: 'run', agentRunId: 'agent', steps: Array.from({ length: 200 }, (_, seq) => ({ ...input, evidenceId: 'step-' + seq })) },
  })) })
  const completed = f.service.snapshot(f.device, f.group.id)
  assert.equal(completed.messages.reduce((sum, m) => sum + m.events.length, 0), 512)
  assert.equal(completed.messages.at(-1).events.length, 200)
  assert(completed.messages.at(-1).events[0].summary.includes('Checking project'))
  assert(!JSON.stringify(completed).includes('secret123'))
  assert(!JSON.stringify(completed).includes('private-reasoning-body'))
  assert.throws(() => f.service.snapshot(f.device, f.other.id), { code: 'conversation-denied' })
})

test('pairing is single-use, time bounded and persists only credential hashes', async t => {
  const f = await setup(t)
  assert(!fs.readFileSync(f.storagePath, 'utf8').includes(f.token))
  assert.throws(() => f.service.pair({ code: '00000000', name: 'Other' }), { code: 'pairing-rejected' })
  const next = f.service.beginPairing()
  f.service.now = () => next.expiresAt + 1
  assert.throws(() => f.service.pair({ code: next.code, name: 'Other' }), { code: 'pairing-rejected' })
  for (let i = 0; i < 7; i++) assert.throws(() => f.service.pair({ code: '11111111', name: 'Other' }))
  assert.throws(() => f.service.beginPairing(), { code: 'pairing-rate-limited' })
})

test('device presence expires after disconnect without removing its pairing authorization', async t => {
  let now = 100000
  const f = await setup(t, { now: () => now })
  const base = 'http://127.0.0.1:' + f.service.port
  const status = () => f.service.desktopStatus().devices.find(device => device.id === f.device.id)
  assert.equal(status().online, true)
  now += 15000
  const heartbeat = await fetch(base + '/v1/presence', {
    method: 'POST', headers: { authorization: 'Bearer ' + f.token, 'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(heartbeat.status, 200)
  assert.equal((await heartbeat.json()).at, now)
  assert.equal(status().lastSeenAt, now)
  now += 45001
  assert.equal(status().online, false)
  assert.equal(f.service.desktopStatus().devices.length, 1)
  assert.equal(f.service.authorize(f.token).id, f.device.id)
  assert.equal((await fetch(base + '/v1/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  f.service.revoke(f.device.id)
  assert.equal(f.service.desktopStatus().devices.length, 0)
})

test('scope is enforced on list, history, send and after scope removal', async t => {
  const f = await setup(t)
  assert.deepEqual(f.service.list(f.device).items.map(g => g.id), [f.group.id])
  assert.throws(() => f.service.snapshot(f.device, f.other.id), { code: 'conversation-denied' })
  await assert.rejects(f.service.send(f.device, { requestId: 'wrong', groupId: f.other.id, text: 'hello' }), { code: 'conversation-denied' })
  await f.service.configure({ enabled: true, groupIds: [] })
  assert.throws(() => f.service.snapshot(f.device, f.group.id), { code: 'conversation-denied' })
  assert.equal(f.calls(), 0)
})

test('all-conversation pairing covers future direct chats and groups without changing old device scopes', async t => {
  const f = await setup(t)
  await f.service.configure({ enabled: true, accessMode: 'all' })
  assert.equal(f.service.desktopStatus().accessMode, 'all')
  assert.equal(f.service.desktopStatus().devices[0].accessMode, 'selected')
  assert.deepEqual(f.service.list(f.device).items.map(group => group.id), [f.group.id])
  const pairing = f.service.beginPairing()
  const { token } = f.service.pair({ code: pairing.code, name: 'All chats phone' })
  const device = f.service.authorize(token)
  assert.equal(device.accessMode, 'all')
  assert.deepEqual(device.groupIds, [])
  const future = f.workspace.createGroup({ name: 'Future', conversationType: 'direct', directAgentKind: 'codex', allowWrite: false })
  const team = f.workspace.createGroup({ name: 'Future team', conversationType: 'group', agentKinds: ['codex', 'hermes'], allowWrite: false })
  assert.deepEqual(new Set(f.service.list(device).items.map(g => g.id)), new Set([f.group.id, f.other.id, future.id, team.id]))
  assert.equal(f.service.snapshot(device, future.id).group.id, future.id)
  assert.equal(f.service.snapshot(device, team.id).group.conversationType, 'group')
  assert.throws(() => f.service.snapshot(f.device, future.id), { code: 'conversation-denied' })
  await assert.rejects(f.service.send(f.device, { requestId: 'old-device-new-chat', groupId: future.id, text: 'hi' }), { code: 'conversation-denied' })
  assert.throws(() => f.service.snapshot(device, 'missing-id'), { code: 'conversation-unavailable' })
  await f.service.send(device, { requestId: 'future-chat', groupId: future.id, text: 'hi' })
  f.gate.resolve(); await Promise.all([...f.service.jobs])
  assert.equal(f.calls(), 1)
  assert.equal(f.workspace.getGroup(future.id).allowWrite, false)
  const restarted = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace, port: 0 })
  assert.equal(restarted.authorize(token).accessMode, 'all')
  assert.equal(restarted.list(restarted.authorize(token)).items.length, 4)
  assert.deepEqual(restarted.list(restarted.authorize(f.token)).items.map(g => g.id), [f.group.id])
})

test('an empty all-conversation workspace can pair, and later chats receive streaming events', async t => {
  const f = await setup(t)
  await f.service.configure({ enabled: true, accessMode: 'all', groupIds: [] })
  const originalSnapshot = f.workspace.snapshot.bind(f.workspace)
  f.workspace.snapshot = () => ({ ...originalSnapshot(), groups: [] })
  const pairing = f.service.beginPairing()
  const { token } = f.service.pair({ code: pairing.code, name: 'Empty phone' })
  const device = f.service.authorize(token)
  assert.deepEqual(f.service.list(device).items, [])
  f.workspace.snapshot = originalSnapshot
  const group = f.workspace.createGroup({ name: 'Later', conversationType: 'direct', directAgentKind: 'codex' })
  const chunks = [], client = { token, groupId: group.id, res: { writableLength: 0, write: value => chunks.push(value), end() { this.ended = true } } }
  f.service.clients.add(client)
  f.workspace.emit('run-event', { type: 'answer_delta', groupId: group.id, delta: 'new-chat-live' })
  assert.match(chunks.at(-1), /new-chat-live/)
  f.workspace.emit('changed')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert(chunks.some(value => value.includes('"type":"changed"')))
  f.service.revoke(device.id)
  assert.equal(client.res.ended, true)
  assert.throws(() => f.service.authorize(token), { code: 'device-required' })
})

test('all-scope devices obey scope narrowing, disable and invalidation of outstanding pairing codes', async t => {
  const f = await setup(t)
  await f.service.configure({ enabled: true, accessMode: 'all' })
  const pairing = f.service.beginPairing()
  const { token } = f.service.pair({ code: pairing.code, name: 'All phone' })
  const device = f.service.authorize(token)
  const stale = f.service.beginPairing()
  await f.service.configure({ enabled: true, groupIds: [f.group.id] })
  assert.throws(() => f.service.pair({ code: stale.code, name: 'Stale code' }), { code: 'pairing-rejected' })
  assert.deepEqual(f.service.list(device).items.map(g => g.id), [f.group.id])
  assert.throws(() => f.service.snapshot(device, f.other.id), { code: 'conversation-denied' })
  await f.service.configure({ enabled: false, groupIds: [f.group.id] })
  assert.throws(() => f.service.authorize(token), { code: 'device-required' })
  assert.throws(() => f.service.beginPairing(), { code: 'remote-disabled' })
  assert.throws(() => f.service.pair({ code: stale.code, name: 'Off' }), { code: 'remote-disabled' })
})

test('legacy persisted permissions remain selected and malformed access modes are rejected', async t => {
  const f = await setup(t)
  const saved = JSON.parse(fs.readFileSync(f.storagePath, 'utf8'))
  delete saved.accessMode
  for (const device of saved.devices) delete device.accessMode
  fs.writeFileSync(f.storagePath, JSON.stringify(saved))
  const legacy = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace, port: 0 })
  assert.equal(legacy.data.accessMode, 'selected')
  assert.deepEqual(legacy.list(legacy.authorize(f.token)).items.map(g => g.id), [f.group.id])
  for (const accessMode of ['invalid', '', null, true]) {
    await assert.rejects(f.service.configure({ enabled: true, accessMode, groupIds: [] }), { code: 'invalid-settings' })
  }
  await assert.rejects(f.service.configure({ enabled: true, accessMode: 'all', groupIds: [f.group.id] }), { code: 'invalid-settings' })
  await assert.rejects(f.service.configure({ enabled: true, accessMode: 'all', allowWrite: true }), { code: 'invalid-settings' })
  saved.accessMode = 'invalid'; fs.writeFileSync(f.storagePath, JSON.stringify(saved))
  assert.throws(() => new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace }), /VEIL_REMOTE_STORAGE_INVALID/)
})

test('native Harness association exposes only a validated session identity', async t => {
  const f = await setup(t)
  f.group.harnessSessionId = 'native-test'
  assert.equal(f.service.list(f.device).items[0].harnessSessionId, undefined)
  f.group.directAgentKind = 'deepseek-harness'
  assert.equal(f.service.list(f.device).items[0].harnessSessionId, 'native-test')
  f.group.harnessSessionId = '../not-an-identity'
  assert.equal(f.service.list(f.device).items[0].harnessSessionId, undefined)
  assert.equal(f.service.list(f.device).items[0].workdir, undefined)
})

test('durable acceptance returns before completion, duplicate retries execute once and cannot mutate command', async t => {
  const f = await setup(t)
  const input = { requestId: 'send-once', groupId: f.group.id, text: 'hello' }
  const receipt = await f.service.send(f.device, input)
  assert.equal(receipt.state, 'accepted')
  assert(fs.readFileSync(f.storagePath, 'utf8').includes('send-once'))
  assert.equal((await f.service.send(f.device, input)).requestId, receipt.requestId)
  await assert.rejects(f.service.send(f.device, { ...input, text: 'changed' }), { code: 'request-conflict' })
  await assert.rejects(f.service.send(f.device, { ...input, requestId: 'unsafe', allowWrite: true }), { code: 'invalid-message' })
  for (let i = 0; i < 40 && f.calls() === 0; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(f.calls(), 1)
  f.gate.resolve(); await Promise.all([...f.service.jobs])
  assert.equal(f.calls(), 1)
  const final = f.service.request(f.device, input.requestId)
  assert.equal(final.state, 'completed')
  assert(final.messageId)
  assert.equal(f.workspace.snapshot().messages.filter(m => m.role === 'user' && m.groupId === f.group.id).length, 1)
  assert.equal(f.workspace.getGroup(f.group.id).allowWrite, false)
})

test('restarted service never redispatches an uncertain receipt', async t => {
  const f = await setup(t)
  const input = { requestId: 'restart-once', groupId: f.group.id, text: 'hello' }
  await f.service.send(f.device, input)
  const restarted = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace, port: 0 })
  assert.equal((await restarted.send(restarted.authorize(f.token), input)).state, 'interrupted')
  assert.equal(restarted.jobs.size, 0)
})

test('failed receipt persistence prevents Agent dispatch', async t => {
  const f = await setup(t)
  f.service.save = () => { throw new Error('disk-full') }
  await assert.rejects(f.service.send(f.device, { requestId: 'disk-full', groupId: f.group.id, text: 'hello' }))
  assert.equal(f.calls(), 0)
  assert.equal(f.service.data.requests.length, 0)
})

test('an Agent failure is exposed in the durable receipt even when sendMessage resolves', async t => {
  const f = await setup(t, { agentOutcome: 'failed' })
  await f.service.send(f.device, { requestId: 'agent-failed', groupId: f.group.id, text: 'hello' })
  f.gate.resolve(); await Promise.all([...f.service.jobs])
  assert.equal(f.service.request(f.device, 'agent-failed').state, 'failed')
})

test('revocation during an asynchronous host busy check prevents dispatch', async t => {
  const checked = deferred()
  const f = await setup(t, { linkedBusy: () => checked.promise })
  const sending = f.service.send(f.device, { requestId: 'revoked-during-check', groupId: f.group.id, text: 'hello' })
  f.service.revoke(f.device.id); checked.resolve(false)
  await assert.rejects(sending, { code: 'device-required' })
  assert.equal(f.calls(), 0); assert.equal(f.service.data.requests.length, 0)
})

test('reconnect replays only events after the acknowledged cursor', async t => {
  const f = await setup(t)
  f.service.publish('changed', f.group.id)
  const cursor = f.service.seq
  f.service.publish('run-event', f.group.id, { event: { delta: 'after-cursor' } })
  const controller = new AbortController()
  const response = await fetch('http://127.0.0.1:' + f.service.port + '/v1/events?' + new URLSearchParams({ groupId: f.group.id, epoch: f.service.epoch, cursor }), {
    headers: { authorization: 'Bearer ' + f.token }, signal: controller.signal })
  const text = new TextDecoder().decode((await response.body.getReader().read()).value)
  assert.match(text, /after-cursor/); assert(!text.includes('"type":"changed"')); assert(!text.includes('"type":"resync"'))
  controller.abort()
})

test('HTTP rejects unauthorized clients and browser origins and streams recovery fences', async t => {
  const f = await setup(t)
  const base = 'http://127.0.0.1:' + f.service.port
  assert.equal((await fetch(base + '/v1/conversations')).status, 401)
  assert.equal((await fetch(base + '/v1/health', { headers: { Origin: 'https://evil.test' } })).status, 403)
  const headers = { authorization: 'Bearer ' + f.token }
  const snapshot = await (await fetch(base + '/v1/snapshot?groupId=' + f.group.id, { headers })).json()
  assert(!JSON.stringify(snapshot).includes('workdir'))
  assert(!JSON.stringify(snapshot).includes('executable'))
  const controller = new AbortController()
  const response = await fetch(base + '/v1/events?' + new URLSearchParams({ groupId: f.group.id, epoch: 'old', cursor: '99999' }), { headers, signal: controller.signal })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /resync/)
  controller.abort(); await reader.cancel().catch(() => {})
  f.service.revoke(f.device.id)
  assert.equal((await fetch(base + '/v1/conversations', { headers })).status, 401)
})

test('event replay is bounded and revocation terminates active subscribers', async t => {
  const f = await setup(t)
  const chunks = [], client = { token: f.token, groupId: f.group.id, res: { writableLength: 0, write: chunk => chunks.push(chunk), end() { this.ended = true } } }
  f.service.clients.add(client)
  f.service.publish('run-event', f.group.id, { event: { type: 'answer_delta', delta: 'hello' } })
  assert.match(chunks[0], /hello/)
  for (let i = 0; i < 600; i++) f.service.publish('changed', f.group.id)
  assert.equal(f.service.events.length, 512)
  f.service.revoke(f.device.id)
  assert.equal(client.res.ended, true)
})

test('group sends persist explicit recipients and reuse the native orchestration path', async t => {
  const f = await setup(t)
  const group = f.workspace.createGroup({ name: 'Team', conversationType: 'group', agentKinds: ['codex', 'hermes'], workdir: f.directory, allowWrite: false })
  await f.service.configure({ enabled: true, groupIds: [group.id] })
  const pairing = f.service.beginPairing(); const paired = f.service.pair({ code: pairing.code, name: 'Group phone' })
  const device = f.service.authorize(paired.token)
  const input = { requestId: 'group-send', groupId: group.id, text: '@Codex 请检查；@Hermes 请总结', targetKinds: ['codex', 'hermes'], executionMode: 'manual' }
  const receipt = await f.service.send(device, input)
  assert.deepEqual(receipt.targetKinds, ['codex', 'hermes'])
  assert.equal(receipt.executionMode, 'manual')
  assert.deepEqual(f.service.data.requests.at(-1).targetKinds, ['codex', 'hermes'])
  assert.equal(f.service.data.requests.at(-1).executionMode, 'manual')
  await assert.rejects(f.service.send(device, { ...input, requestId: 'group-conflict', targetKinds: ['codex'] }), { code: 'recipient-assignment-conflict' })
  f.gate.resolve(); await Promise.all([...f.service.jobs])
})
