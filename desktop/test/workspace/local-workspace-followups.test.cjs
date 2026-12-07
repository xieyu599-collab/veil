const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { fixture, deferred } = require('../support/local-workspace-test-helpers.cjs')
const { attachmentIdsFromSnapshot } = require('../../src/attachments/attachment-service.cjs')
const until = async check => { for (let n = 0; n < 200; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)) } throw Error('Condition not reached') }

async function setup(t) {
  const { options, directory } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const first = deferred(), calls = []
  options.runAgent = async (_agent, prompt) => {
    calls.push(prompt)
    if (calls.length === 1) return first.promise
    return { text: 'Follow-up received', outcome: 'completed' }
  }
  const workspace = new LocalWorkspace(options)
  await workspace.refreshAgents()
  const group = workspace.createGroup({ name: 'Queue', agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex', workdir: directory, allowWrite: false })
  const request = text => ({ groupId: group.id, text, targetKinds: ['codex'], mode: 'manual', maxRounds: 1 })
  const sending = workspace.sendMessage(request('Initial question'))
  await until(() => calls.length === 1)
  const runId = workspace.activeRuns.get(group.id).runId
  return { workspace, group, request, first, sending, runId, calls }
}

test('follow-ups wait for success, run in order, and keep execution in the normal workspace path', async t => {
  const f = await setup(t), w = f.workspace
  await w.followups.enqueue(f.request('Second question'), f.runId)
  await w.followups.enqueue(f.request('Third question'), f.runId)
  assert.equal(f.calls.length, 1)
  assert.equal(w.snapshot().queuedMessages.length, 2)
  f.first.resolve({ text: 'Initial answer', outcome: 'completed' }); await f.sending
  await until(() => f.calls.length === 3 && !w.followups.items.length)
  const questions = w.state.messages.filter(m => m.role === 'user').map(m => m.content)
  assert.deepEqual(questions, ['Initial question', 'Second question', 'Third question'])
  assert.equal(w.state.messages.filter(m => m.role === 'agent').length, 3)
})

test('queued cancellation is scoped, returns a draft, and prevents execution', async t => {
  const f = await setup(t), w = f.workspace
  const id = await w.followups.enqueue(f.request('Take back'), f.runId)
  assert.throws(() => w.followups.cancel('another-group', id), /FOLLOWUP_UNAVAILABLE/)
  assert.equal(w.followups.cancel(f.group.id, id).text, 'Take back')
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.calls.length, 1)
})

test('permission changes pause follow-ups instead of granting queued work new privileges', async t => {
  const f = await setup(t), w = f.workspace
  await w.followups.enqueue(f.request('Do this next'), f.runId)
  f.group.allowWrite = true
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
  await until(() => w.followups.items[0]?.status === 'paused')
  assert.equal(f.calls.length, 1)
  assert.equal(w.followups.cancel(f.group.id, w.followups.items[0].id).text, 'Do this next')
})

test('rejects stale runs, unexpected input and capacity overflow before automatic dispatch', async t => {
  const f = await setup(t), w = f.workspace
  await assert.rejects(() => w.followups.enqueue(f.request('Stale'), 'old-run'), /FOLLOWUP_UNAVAILABLE/)
  await assert.rejects(() => w.followups.enqueue({ ...f.request('Bad'), executable: 'untrusted' }, f.runId), /MESSAGE_INVALID/)
  for (let i = 0; i < 10; i++) await w.followups.enqueue(f.request(`Next ${i}`), f.runId)
  await assert.rejects(() => w.followups.enqueue(f.request('Too many'), f.runId), /FOLLOWUP_LIMIT/)
  for (const item of [...w.followups.items]) w.followups.cancel(f.group.id, item.id)
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
})

test('queued attachments remain referenced for cleanup without exposing local paths', () => {
  assert.deepEqual(attachmentIdsFromSnapshot({ queuedMessages: [{ groupId: 'one', attachments: [{ id: 'pending-image' }] }] }), ['pending-image'])
  assert.deepEqual(attachmentIdsFromSnapshot({ queuedMessages: [{ groupId: 'one', attachments: [{ id: 'pending-image' }] }] }, 'two'), [])
})

test('stopping the original task pauses its follow-ups rather than silently starting them', async t => {
  const f = await setup(t), w = f.workspace
  const id = await w.followups.enqueue(f.request('Must not auto-start'), f.runId)
  const stopping = w.stop(f.group.id, f.runId)
  f.first.resolve({ text: 'Stopped', outcome: 'completed' })
  await stopping; await f.sending
  await until(() => w.followups.items[0]?.status === 'paused')
  assert.equal(f.calls.length, 1)
  assert.equal(w.followups.cancel(f.group.id, id).text, 'Must not auto-start')
})

test('deleting an idle conversation removes its paused follow-ups', async t => {
  const f = await setup(t), w = f.workspace
  await w.followups.enqueue(f.request('Pending question'), f.runId)
  f.group.allowWrite = true
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
  await until(() => w.followups.items[0]?.status === 'paused')
  w.deleteGroup(f.group.id)
  assert.equal(w.followups.items.length, 0)
  assert.equal(w.snapshot().queuedMessages, undefined)
})

test('queued history is validated again before dispatch and is not appended twice', async t => {
  const f = await setup(t), w = f.workspace
  const { searchHistory } = require('../../src/workspace/history-memory.cjs')
  const origin = w.createGroup({ name: 'Evidence', agentKinds: ['codex'] })
  w.addMessage(origin.id, 'user', 'Unique ESP32 source')
  const hits = searchHistory(w, { query: 'ESP32', groupIds: [origin.id] })
  await w.followups.enqueue({ ...f.request('Next with evidence'),
    historyContext: { groupIds: [origin.id], references: hits.map(({ id, hash }) => ({ id, hash })) } }, f.runId)
  assert.equal(w.followups.items[0].input.text, 'Next with evidence')
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
  await until(() => !w.followups.items.length)
  const message = w.state.messages.find(m => m.role === 'user' && m.content.startsWith('Next with evidence'))
  assert.equal(message.content.split('<veil-history-context>').length, 2)
})

test('disabling automatic recall before queued dispatch prevents new history attachment', async t => {
  const f = await setup(t), w = f.workspace
  const { saveHistorySettings } = require('../../src/workspace/history-settings.cjs')
  const origin = w.createGroup({ name: 'Evidence', agentKinds: ['codex'] })
  w.addMessage(origin.id, 'user', 'Private ESP32 source')
  const settings = { groupId: f.group.id, enabled: true, groupIds: [origin.id] }
  saveHistorySettings(w, settings)
  await w.followups.enqueue(f.request('Continue ESP32'), f.runId)
  assert.equal(w.followups.items[0].input.text, 'Continue ESP32')
  saveHistorySettings(w, { ...settings, enabled: false })
  f.first.resolve({ text: 'Done', outcome: 'completed' }); await f.sending
  await until(() => !w.followups.items.length)
  assert.doesNotMatch(f.calls.at(-1), /Private ESP32 source/)
  assert.equal(w.state.messages.filter(m => m.role === 'user').at(-1).content, 'Continue ESP32')
})
