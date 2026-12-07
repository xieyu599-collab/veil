const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { VeilMobileService } = require('../../src/remote/mobile-service.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture, deferred } = require('../support/local-workspace-test-helpers.cjs')
const waitFor = async fn => { for (let n = 0; n < 400; n++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)) } assert.fail('Timed out waiting for local execution') }

async function setup(t, { interactive = false, steerError = '', outcome = 'completed' } = {}) {
  const f = fixture(), gates = [], calls = [], steers = []
  f.options.runAgent = async (_agent, prompt, _dir, options) => {
    const gate = deferred(); gates.push(gate); calls.push(prompt)
    if (outcome !== 'completed' && gates.length > 1) gate.resolve()
    if (interactive) await options.onInteractiveReady?.({ steer: async text => { if (steerError) throw new Error(steerError); steers.push(text) } })
    options.onEvent({ type: 'answer_delta', status: 'running', delta: 'answer' })
    await gate.promise
    return { text: 'done', outcome }
  }
  const workspace = new LocalWorkspace(f.options); await workspace.refreshAgents()
  const group = workspace.createGroup({ conversationType: 'direct', directAgentKind: 'codex', workdir: f.directory, allowWrite: false })
  const storagePath = path.join(f.directory, 'mobile.json')
  const service = new VeilMobileService({ storagePath, getWorkspace: () => workspace, port: 0 })
  await service.configure({ enabled: true, accessMode: 'all' })
  const paired = service.pair({ code: service.beginPairing().code, name: 'Phone' }), device = service.authorize(paired.token)
  t.after(async () => {
    await service.close()
    for (const gate of gates) gate.resolve()
    await Promise.allSettled([...service.jobs])
    assert(path.basename(f.directory).startsWith('veil-workspace-'))
    fs.rmSync(f.directory, { recursive: true, force: true })
  })
  const send = (requestId, mode, text = requestId) => service.send(device, { requestId, groupId: group.id, text, ...(mode ? { mode } : {}) })
  const start = async () => { const receipt = await send('first'); await waitFor(() => calls.length === 1 && workspace.activeRuns.get(group.id)?.agentControllers.size); return receipt }
  return { service, workspace, group, storagePath, device, calls, gates, steers, send, start }
}

test('busy follow-up is durably queued, survives a lost ACK and runs once after the original completes', async t => {
  const f = await setup(t); await f.start()
  const receipt = await f.send('next', 'steer')
  assert.equal(receipt.state, 'queued'); assert.equal(receipt.deliveryMode, 'queued')
  assert.equal(f.calls.length, 1)
  assert.equal(JSON.parse(fs.readFileSync(f.storagePath)).requests.find(r => r.requestId === 'next').mobileCommand.text, 'next')
  assert.deepEqual(await f.send('next', 'steer'), receipt)
  assert.equal(f.service.snapshot(f.device, f.group.id).pendingMessages[0].content, 'next')
  f.gates[0].resolve(); await waitFor(() => f.calls.length === 2)
  assert.equal(f.workspace.state.messages.filter(m => m.role === 'user' && m.content === 'next').length, 1)
  f.gates[1].resolve(); await waitFor(() => f.service.request(f.device, 'next').state === 'completed')
  assert.equal(f.service.snapshot(f.device, f.group.id).pendingMessages.length, 0)
})

test('Codex steering reaches its interactive run once and returns the exact durable user message ID', async t => {
  const f = await setup(t, { interactive: true }); await f.start()
  assert.equal(f.service.snapshot(f.device, f.group.id).interaction.canSteer, true)
  const receipt = await f.send('guide', 'steer')
  assert.equal(receipt.deliveryMode, 'steered'); assert.equal(receipt.state, 'completed')
  assert.equal(receipt.runId, f.service.request(f.device, 'first').runId)
  assert.equal(f.workspace.state.messages.find(m => m.id === receipt.messageId).content, 'guide')
  assert.deepEqual(f.steers, ['guide']); assert.equal(f.calls.length, 1)
  await f.send('guide', 'steer'); assert.equal(f.steers.length, 1)
  await assert.rejects(f.send('guide', 'queue'), { code: 'request-conflict' })
})

test('explicit queue mode never steers even when Codex is ready', async t => {
  const f = await setup(t, { interactive: true }); await f.start()
  assert.equal((await f.send('later', 'queue')).deliveryMode, 'queued')
  assert.equal(f.steers.length, 0); assert.equal(f.calls.length, 1)
})

test('concurrent retries reserve one queued command, while distinct commands stay FIFO', async t => {
  const f = await setup(t); await f.start()
  const receipts = await Promise.all(Array.from({ length: 5 }, () => f.send('same', 'queue')))
  assert(receipts.every(r => r.requestId === 'same'))
  await f.send('third', 'queue')
  assert.equal(f.service.data.requests.length, 3)
  f.gates[0].resolve(); await waitFor(() => f.calls.length === 2)
  assert(f.calls[1].includes('same'))
  f.gates[1].resolve(); await waitFor(() => f.calls.length === 3)
  assert(f.calls[2].includes('third'))
})

test('a revoked phone cannot execute its queued follow-up', async t => {
  const f = await setup(t); await f.start(); await f.send('queued', 'queue')
  f.service.revoke(f.device.id); f.gates[0].resolve()
  await waitFor(() => f.service.data.requests.find(r => r.requestId === 'queued').state === 'failed')
  assert.equal(f.calls.length, 1)
})

test('permission changes while queued prevent dispatch', async t => {
  const f = await setup(t); await f.start(); await f.send('queued', 'queue')
  f.workspace.getGroup(f.group.id).allowWrite = true
  f.gates[0].resolve(); await waitFor(() => f.service.request(f.device, 'queued').state === 'failed')
  assert.equal(f.service.request(f.device, 'queued').error, 'conversation-changed'); assert.equal(f.calls.length, 1)
})

test('an external VS Code writer keeps a follow-up queued and dispatches it exactly once when released', async t => {
  const f = await setup(t)
  let busy = true, checks = 0
  f.service.nativeStatus = () => ({ running: busy })
  f.service.linkedBusy = async () => { checks++; return busy }
  const receipt = await f.send('external-followup', 'steer')
  assert.equal(receipt.state, 'queued')
  await waitFor(() => checks > 0)
  assert.equal(f.service.request(f.device, 'external-followup').state, 'queued')
  assert.equal(f.calls.length, 0)
  await new Promise(r => setTimeout(r, 80))
  assert.equal(checks, 1, 'no immediate retry loop while the native writer is busy')
  busy = false
  await waitFor(() => f.calls.length === 1)
  f.gates[0].resolve()
  await waitFor(() => f.service.request(f.device, 'external-followup').state === 'completed')
  await f.send('external-followup', 'steer')
  assert.equal(f.calls.length, 1)
})

test('native VS Code delivery bypasses writer contention, persists one queue submission and tracks its receipt', async t => {
  const f = await setup(t)
  let submissions = 0, observed = 0, completed = false
  f.service.nativeStatus = () => ({ source: 'relay', running: true })
  f.service.linkedBusy = async () => assert.fail('native queue must not be blocked by writer lock')
  f.service.enqueueNative = async (groupId, clientId, text) => {
    submissions++; assert.equal(groupId, f.group.id); assert.match(clientId, /^[a-f0-9]{64}$/); assert.equal(text, 'native')
    return { queued: true, queueId: 'native-queue' }
  }
  f.service.nativeDelivery = async () => { observed++; return completed ? { state: 'completed', messageId: 'native-user', turnId: 'native-turn' } : { state: 'queued', waitingOwner: true } }
  await f.send('native', 'queue')
  await waitFor(() => f.service.data.requests[0].nativeQueued)
  assert.equal(f.calls.length, 0); assert.equal(submissions, 1)
  await f.service.followups.drain(); await waitFor(() => observed > 0)
  assert.equal(f.service.request(f.device, 'native').deliveryMode, 'native-waiting-owner')
  await f.send('native', 'queue'); assert.equal(submissions, 1)
  completed = true; await f.service.followups.drain()
  await waitFor(() => f.service.request(f.device, 'native').state === 'completed')
  assert.equal(f.service.request(f.device, 'native').messageId, 'native-user')
  assert.equal(submissions, 1)
})

test('unconfirmed native enqueue is never replayed and is reported as uncertain', async t => {
  const f = await setup(t); let submissions = 0
  f.service.nativeStatus = () => ({ source: 'relay' })
  f.service.enqueueNative = async () => { submissions++; throw Error('lost acknowledgement') }
  await f.send('uncertain-native', 'queue')
  await waitFor(() => f.service.request(f.device, 'uncertain-native').state === 'interrupted')
  await f.send('uncertain-native', 'queue'); await f.service.followups.drain()
  assert.equal(submissions, 1)
  assert.equal(f.service.request(f.device, 'uncertain-native').error, 'native-delivery-unconfirmed')
})

test('service restart observes an acknowledged native queue without resubmitting its message', async t => {
  const f = await setup(t); let submissions = 0
  f.service.nativeStatus = () => ({ source: 'relay' })
  f.service.enqueueNative = async () => { submissions++; return { queued: true, queueId: 'durable-native' } }
  await f.send('native-restart', 'queue')
  await waitFor(() => f.service.data.requests[0].nativeQueued)
  await f.service.close()
  const restored = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace, port: 0,
    nativeStatus: () => ({ source: 'relay' }), enqueueNative: async () => assert.fail('must not resubmit'),
    nativeDelivery: async () => ({ state: 'completed', messageId: 'native-user', turnId: 'native-turn' }) })
  t.after(() => restored.close())
  assert.equal(restored.request(f.device, 'native-restart').state, 'queued')
  await restored.start(); await restored.followups.drain()
  await waitFor(() => restored.request(f.device, 'native-restart').state === 'completed')
  assert.equal(submissions, 1)
})

test('equivalent Windows cwd spellings do not invalidate an accepted follow-up', { skip: process.platform !== 'win32' }, async t => {
  const f = await setup(t)
  const directory = f.group.workdir
  f.group.workdir = require('node:path').toNamespacedPath(directory)
  await f.send('same-directory', 'queue')
  f.group.workdir = directory
  await waitFor(() => f.calls.length === 1)
  f.gates[0].resolve()
  await waitFor(() => f.service.request(f.device, 'same-directory').state === 'completed')
})

test('service restart reports an interrupted queued command without redispatching it', async t => {
  const f = await setup(t); await f.start(); await f.send('queued', 'queue'); await f.service.close()
  const restored = new VeilMobileService({ storagePath: f.storagePath, getWorkspace: () => f.workspace, port: 0 })
  assert.equal(restored.request(f.device, 'queued').state, 'interrupted')
  assert.equal(restored.snapshot(f.device, f.group.id).pendingMessages[0].state, 'interrupted')
  f.gates[0].resolve(); await new Promise(r => setTimeout(r, 40)); assert.equal(f.calls.length, 1)
})

test('receipt persistence failure prevents a new execution', async t => {
  const f = await setup(t), save = f.service.save
  f.service.save = () => { throw new Error('disk full') }
  await assert.rejects(f.send('new', 'steer'), /disk full/)
  f.service.save = save
  assert.equal(f.calls.length, 0); assert.equal(f.service.data.requests.length, 0)
})

test('an uncertain steering error never falls through to a second Agent turn', async t => {
  const f = await setup(t, { interactive: true, steerError: 'transport-lost' }); await f.start()
  const receipt = await f.send('guide', 'steer')
  assert.equal(receipt.state, 'interrupted'); assert.equal(receipt.error, 'steering-unconfirmed')
  f.gates[0].resolve(); await new Promise(r => setTimeout(r, 40)); assert.equal(f.calls.length, 1)
})

test('a failed pre-steering receipt commit never delivers or replays the instruction', async t => {
  const f = await setup(t, { interactive: true }); await f.start()
  const save = f.service.save.bind(f.service)
  f.service.save = () => {
    if (f.service.data.requests.some(r => r.requestId === 'guide' && r.deliveryMode === 'steering')) throw new Error('disk full')
    save()
  }
  const receipt = await f.send('guide', 'steer')
  assert.equal(receipt.state, 'interrupted'); assert.equal(receipt.error, 'receipt-persist-failed')
  f.service.save = save
  await f.send('guide', 'steer')
  assert.equal(f.steers.length, 0); assert.equal(f.calls.length, 1)
})

test('a post-dispatch receipt write failure keeps ownership until execution settles and pauses the queue', async t => {
  const f = await setup(t); await f.start(); await f.send('next', 'queue'); await f.send('third', 'queue')
  const save = f.service.save.bind(f.service)
  f.service.save = () => {
    if (f.service.data.requests.some(r => r.requestId === 'next' && r.runId && r.state === 'accepted')) throw new Error('disk full')
    save()
  }
  f.gates[0].resolve(); await waitFor(() => f.calls.length === 2)
  assert.equal(f.service.followups.executing.has(f.group.id), true)
  assert.equal(f.service.request(f.device, 'third').state, 'queued')
  f.gates[1].resolve(); await waitFor(() => f.service.request(f.device, 'third').state === 'failed')
  assert.equal(f.service.request(f.device, 'next').error, 'receipt-persist-failed')
  assert.equal(f.calls.length, 2)
  f.service.save = save
})

test('an explicit unsupported steering response safely queues the command', async t => {
  const f = await setup(t, { interactive: true, steerError: 'LOCAL_AGENT_STEER_UNAVAILABLE' }); await f.start()
  assert.equal((await f.send('guide', 'steer')).deliveryMode, 'queued')
  f.gates[0].resolve(); await waitFor(() => f.calls.length === 2)
})

test('a failed original run pauses remaining queued messages', async t => {
  const f = await setup(t, { outcome: 'failed' }); await f.start(); await f.send('queued', 'queue')
  f.gates[0].resolve(); await waitFor(() => f.service.request(f.device, 'queued').state === 'failed')
  assert.equal(f.service.request(f.device, 'queued').error, 'previous-run-incomplete')
  assert.equal(f.workspace.state.messages.some(m => m.role === 'user' && m.content === 'queued'), false)
})

test('queue capacity and input modes are validated without changing accepted commands', async t => {
  const f = await setup(t); await f.start()
  for (let n = 0; n < 10; n++) await f.send('queued-' + n, 'queue')
  await assert.rejects(f.send('overflow', 'queue'), { code: 'followup-limit' })
  await assert.rejects(f.service.send(f.device, { requestId: 'bad', groupId: f.group.id, text: 'bad', mode: 'anything' }), { code: 'invalid-message' })
  assert.equal((await f.send('queued-0', 'queue')).state, 'queued')
})
