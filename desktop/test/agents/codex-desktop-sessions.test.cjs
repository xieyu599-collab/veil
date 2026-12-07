const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { CodexDesktopSessions, historyMessages, nativeWriterBusy } = require('../../src/agents/codex-desktop-sessions.cjs')
const { normalizeLoadedGroup, normalizeLoadedMessage } = require('../../src/workspace/local-workspace-message-records.cjs')
const { registerCodexDesktopSessionsIpc } = require('../../src/shell/main-ipc.cjs')

const threadId = '01a1c4af-5da8-7951-84d9-06da2113ac3b'

test('relay pages retain earlier messages and preserve native source and history options when continuing', async t => {
  const f = fixture(t)
  f.runtime.paginated = true
  f.runtime.source = 'relay'
  f.runtime.credentialKey = 'RELAY_KEY'
  f.runtime.sqliteHome = path.join(f.root, 'isolated-index')
  f.service.readHistory = async (_runtime, action, options) => {
    if (action === 'list') return { data: [f.thread] }
    return { thread: { ...f.thread, turns: options.cursor ? [{ id: 'old', items: [
      { id: 'old-u', type: 'userMessage', content: [{ type: 'text', text: 'Earlier' }] },
      { id: 'old-a', type: 'agentMessage', text: 'Earlier answer' },
    ] }] : f.thread.turns }, nextCursor: options.cursor ? null : 'previous' }
  }
  const listed = await f.service.list()
  assert.equal(listed[0].source, 'relay')
  const { groupId } = await f.service.link(listed[0].runtimeId, threadId)
  assert.equal(f.service.status(groupId).hasEarlier, true)
  await f.service.earlier(groupId)
  assert.deepEqual(f.workspace.state.messages.map(m => m.content), ['Earlier', 'Earlier answer', 'Question', 'Answer'])
  await f.service.refresh(groupId)
  assert.deepEqual(f.workspace.state.messages.map(m => m.content), ['Earlier', 'Earlier answer', 'Question', 'Answer'])
  assert.equal(f.service.status(groupId).hasEarlier, false)
  f.workspace.state.messages.push({ id: 'current-user', groupId, role: 'user', content: 'Continue' })
  f.service.resolveEnvironment = async () => ({ CODEX_HOME: f.root, RELAY_KEY: 'synthetic-credential' })
  await f.service.run({ kind: 'codex' }, 'Continue', f.root, { modelGroupId: groupId }, async (agent, prompt, cwd, options) => {
    assert.equal(options.sessionRef, threadId)
    assert.equal(options.codexPaginatedHistory, true)
    assert.equal(options.codexSqliteHome, f.runtime.sqliteHome)
    assert.equal(options.codexCredentialKey, 'RELAY_KEY')
    assert.equal(options.env.RELAY_KEY, 'synthetic-credential')
    assert.equal(agent.appServerAvailable, true)
    return { text: 'done', sessionRef: threadId }
  })
  assert.doesNotMatch(fs.readFileSync(f.service.storagePath, 'utf8'), /synthetic-credential/)
})

test('imported native progress is attached to the answer instead of disappearing', () => {
  const rows = historyMessages({ id: threadId, createdAt: 1, turns: [{ id: 'one', items: [
    { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Check' }] },
    { id: 'p', type: 'agentMessage', phase: 'commentary', text: 'Checking the file.' },
    { id: 't', type: 'commandExecution', command: 'read file', status: 'completed', exitCode: 0, aggregatedOutput: 'ok' },
    { id: 'a', type: 'agentMessage', text: 'Verified.' },
  ] }] }, 'group')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[1].trace.events.map(e => e.type), ['commentary', 'tool_result_summary'])
  assert.equal(rows[1].trace.events[1].status, 'completed')
  assert.equal(normalizeLoadedMessage(rows[1]).trace.steps.length, 2)
})

test('relay continuation IPC validates the group, rejects overrides and checks native relay availability before mutation', async () => {
  const handlers = new Map()
  const calls = []
  let available = false
  registerCodexDesktopSessionsIpc({ registerTrustedHandle: (name, callback) => handlers.set(name, callback),
    getWorkspace: () => ({ state: { groups: [{ id: 'valid', conversationType: 'direct', directAgentKind: 'codex' },
      { id: 'other', conversationType: 'direct', directAgentKind: 'claude' }] } }),
    getCodexAccounts: () => ({ get: async () => ({ relayAvailable: available }) }),
    getCodexDesktopSessions: () => ({ prepareRelayContinuation: async id => { calls.push(id); return { groupId: 'new', text: 'Task', attachments: [] } } }),
  })
  const invoke = handlers.get('local-codex-desktop:continue-relay')
  for (const args of [[], [{}], ['missing'], ['other'], ['valid', { allowWrite: true, executable: 'override' }]]) {
    await assert.rejects(invoke(...args), /LOCAL_CODEX_DESKTOP_INVALID/)
  }
  await assert.rejects(invoke('valid'), /LOCAL_CODEX_RELAY_UNAVAILABLE/)
  assert.deepEqual(calls, [])
  available = true
  assert.deepEqual(await invoke('valid'), { groupId: 'new', text: 'Task', attachments: [] })
  assert.deepEqual(calls, ['valid'])
})
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-codex-sync-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const runtime = { home: root, executable: path.join(root, 'codex.exe') }
  const thread = { id: threadId, name: 'Desktop test', cwd: root, createdAt: 1700000000,
    turns: [{ id: 'turn1', status: 'completed', items: [
      { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'Question' }] },
      { id: 'a1', type: 'agentMessage', text: 'Answer', phase: 'final_answer' },
    ] }] }
  let lockBusy = false
  const workspace = {
    state: { groups: [], messages: [], sessions: {}, sessionMeta: {} },
    sessionKey: (groupId, kind) => `${groupId}:conversation:${kind}`,
    isGroupBusy: () => false,
    createGroup(input) {
      const group = { ...input, id: randomUUID(), agentKinds: ['codex'] }
      this.state.groups.push(group)
      return group
    },
    deleteGroup(id) { this.state.groups = this.state.groups.filter(group => group.id !== id) },
  }
  workspace.conversations = { commit: fn => fn(workspace.state) }
  const calls = []
  const service = new CodexDesktopSessions({
    getWorkspace: () => workspace, storagePath: path.join(root, 'links.json'),
    runtimes: () => [runtime], writerBusy: async () => lockBusy,
    request: async (_runtime, method, params) => {
      calls.push({ method, params })
      return method === 'thread/list' ? { data: [thread], nextCursor: null } : { thread: structuredClone(thread) }
    },
  })
  return { root, runtime, thread, workspace, calls, service, setBusy: value => { lockBusy = value } }
}

test('lists sanitized metadata and imports an idempotent read-only direct chat', async t => {
  const f = fixture(t)
  const rows = await f.service.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].executable, undefined)
  assert.equal(rows[0].home, undefined)
  const linked = await f.service.link(rows[0].runtimeId, threadId)
  assert.deepEqual(await f.service.link(rows[0].runtimeId, threadId), linked)
  assert.equal(f.workspace.state.groups.length, 1)
  const group = f.workspace.state.groups[0]
  assert.equal(group.allowWrite, false)
  assert.equal(f.workspace.state.sessions[f.workspace.sessionKey(group.id, 'codex')], threadId)
  assert.equal(normalizeLoadedGroup(group).codexDesktopThreadId, threadId)
  assert.deepEqual(f.workspace.state.messages.map(message => message.content), ['Question', 'Answer'])
  assert.ok(f.workspace.state.messages.every(message => normalizeLoadedMessage(message)))
  await f.service.refresh(linked.groupId)
  assert.equal(f.workspace.state.messages.length, 2)
})

test('native writer ownership prevents reading or resuming an active desktop chat', async t => {
  const f = fixture(t)
  f.setBusy(true)
  await assert.rejects(f.service.link(f.service.runtimeId(f.runtime), threadId), /BUSY/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.workspace.state.groups.length, 0)
  f.setBusy(false)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  f.calls.length = 0
  f.setBusy(true)
  assert.deepEqual(await f.service.refresh(groupId), { linked: true, running: true, source: 'account', hasEarlier: false })
  let called = false
  await assert.rejects(f.service.run({ kind: 'codex' }, 'prompt', f.root, { modelGroupId: groupId }, () => { called = true }), /BUSY/)
  assert.equal(called, false)
  assert.equal(f.calls.length, 0)
})

test('uses the desktop runtime and shared index while preserving local messages and traces', async t => {
  const f = fixture(t)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  f.workspace.state.messages.push({ id: 'local-user', groupId, role: 'user', content: 'Follow-up' })
  const runner = async (agent, prompt, cwd, options) => {
    assert.equal(agent.executable, f.runtime.executable)
    assert.equal(options.env.CODEX_HOME, f.runtime.home)
    assert.equal(options.env.CODEX_THREAD_ID, undefined)
    assert.equal(options.codexSqliteHome, undefined)
    assert.equal(options.sessionRef, threadId)
    assert.throws(() => options.onSessionInvalidated(), /UNAVAILABLE/)
    f.thread.turns.push({ id: 'turn2', status: 'completed', items: [
      { id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'Internal composed prompt' }] },
      { id: 'a2', type: 'agentMessage', text: 'Follow-up answer' },
    ] })
    return { sessionRef: threadId, text: 'Follow-up answer' }
  }
  await f.service.run({ kind: 'codex', executable: 'old-cli' }, 'Internal composed prompt', f.root,
    { modelGroupId: groupId }, runner)
  f.workspace.state.messages.push({ id: 'local-agent', groupId, role: 'agent', agentKind: 'codex', content: 'Follow-up answer', trace: { events: [] } })
  await f.service.refresh(groupId)
  assert.deepEqual(f.workspace.state.messages.map(message => message.content), ['Question', 'Answer', 'Follow-up', 'Follow-up answer'])
  assert.deepEqual(f.workspace.state.messages.at(-1).trace, { events: [] })
  await f.service.refresh(groupId)
  assert.equal(f.workspace.state.messages.length, 4)
})

test('rejects malformed selectors and changed project directories', async t => {
  const f = fixture(t)
  await assert.rejects(f.service.link('bad', '../outside'), /INVALID/)
  assert.equal(f.calls.length, 0)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  f.workspace.state.groups[0].workdir = path.dirname(f.root)
  await assert.rejects(f.service.refresh(groupId), /DIRECTORY/)
  await assert.rejects(f.service.run({ kind: 'codex' }, 'prompt', path.dirname(f.root), { modelGroupId: groupId }, () => {}), /DIRECTORY/)
})

test('missing private link metadata fails closed after restart', async t => {
  const f = fixture(t)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  f.service.links = {}
  assert.equal(f.service.linked(groupId), true)
  await assert.rejects(f.service.refresh(groupId), /UNAVAILABLE/)
  await assert.rejects(f.service.run({ kind: 'codex' }, '', f.root, { modelGroupId: groupId }, () => {}), /UNAVAILABLE/)
})

test('recovers a durable local turn mapping after a process restart', async t => {
  const f = fixture(t)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  const link = f.service.links[groupId]
  link.pending = { userId: 'local-user', turnIds: ['turn1'] }
  f.service.save()
  f.workspace.state.messages.push({ id: 'local-user', groupId, role: 'user', content: 'Local text' })
  f.thread.turns.push({ id: 'turn2', status: 'completed', items: [{ id: 'u2', type: 'userMessage', content: [{ type: 'text', text: 'Wrapped text' }] }] })
  const restored = new CodexDesktopSessions({ getWorkspace: () => f.workspace,
    storagePath: f.service.storagePath, runtimes: f.service.runtimes,
    request: f.service.request, writerBusy: f.service.writerBusy })
  await restored.refresh(groupId)
  assert.equal(restored.links[groupId].localTurns.turn2, 'local-user')
  assert.equal(restored.links[groupId].pending, undefined)
  assert.equal(f.workspace.state.messages.at(-1).content, 'Local text')
})

test('history retains native ordering and excludes progress commentary', () => {
  const rows = historyMessages({ id: threadId, turns: [{ id: 't1', items: [
    { id: 'a1', type: 'agentMessage', phase: 'commentary', text: 'Progress' },
    { id: 'a2', type: 'agentMessage', phase: 'final_answer', text: 'Final' },
  ] }] }, 'g')
  assert.deepEqual(rows.map(row => row.content), ['Final'])
})

test('merges repeated native retries and repairs only confirmed quota failures idempotently', () => {
  const user = { id: 'u', groupId: 'g', role: 'user', content: 'Package project' }
  const failed = { id: 'f', groupId: 'g', role: 'system', content: 'Codex failed: LOCAL_AGENT_PROCESS_FAILED',
    system: { key: 'system.agentCallFailed', params: { agent: 'Codex', reason: 'LOCAL_AGENT_PROCESS_FAILED' } },
    trace: { status: 'failed', events: [] } }
  const thread = { id: threadId, turns: [1, 2, 3, 4].map(n => ({ id: `t${n}`, status: 'failed',
    error: { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usage_limit_exceeded' }, items: [] })) }
  const mapping = { t1: 'u', t2: 'u', t3: 'u', t4: 'u' }
  const rows = historyMessages(thread, 'g', [user, failed, user, failed, user, failed], mapping)
  assert.deepEqual(rows.map(row => row.id), ['u', 'f'])
  assert.equal(rows[1].system.params.reason, 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED')
  assert.equal(rows[1].trace, failed.trace)
  assert.deepEqual(historyMessages(thread, 'g', rows, mapping), rows)
  assert.equal(failed.system.params.reason, 'LOCAL_AGENT_PROCESS_FAILED')
  thread.turns[0].error = { message: 'A different failure' }
  assert.equal(historyMessages(thread, 'g', [user, failed], mapping)[1].system.params.reason, 'LOCAL_AGENT_PROCESS_FAILED')
})

test('prepares one persistent local relay continuation without executing, changing permissions or the native link', async t => {
  const f = fixture(t)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  const user = { id: 'local-user', groupId, role: 'user', content: 'Package the existing files', attachments: [{ id: 'attachment-1', name: 'reference.txt' }] }
  const failed = { id: 'failed', groupId, role: 'system', content: 'Codex failed: LOCAL_AGENT_PROCESS_FAILED',
    system: { key: 'system.agentCallFailed', params: { reason: 'LOCAL_AGENT_PROCESS_FAILED' } } }
  f.workspace.state.messages.push(user, failed)
  f.thread.turns.push({ id: 'failed-turn', status: 'failed', error: { codexErrorInfo: 'usage_limit_exceeded' }, items: [] })
  f.service.links[groupId].localTurns['failed-turn'] = user.id
  const originalLink = structuredClone(f.service.links[groupId])
  const result = await f.service.prepareRelayContinuation(groupId)
  assert.notEqual(result.groupId, groupId)
  assert.equal(result.text, user.content)
  assert.deepEqual(result.attachments, user.attachments)
  assert.equal(f.service.linked(result.groupId), false)
  assert.equal(f.service.relayContinuation(result.groupId), true)
  assert.equal(f.workspace.state.groups.find(group => group.id === result.groupId).allowWrite, false)
  assert.deepEqual(f.workspace.state.messages.filter(row => row.groupId === result.groupId).map(row => row.content), ['Question', 'Answer'])
  assert.deepEqual(f.service.links[groupId], originalLink)
  assert.deepEqual(await f.service.prepareRelayContinuation(groupId), result)
  assert.equal(f.workspace.state.groups.length, 2)
  const restored = new CodexDesktopSessions({ getWorkspace: () => f.workspace, storagePath: f.service.storagePath })
  assert.equal(restored.relayContinuation(result.groupId), true)
  f.setBusy(true)
  await assert.rejects(f.service.prepareRelayContinuation(groupId), /BUSY/)
  assert.equal(f.workspace.state.groups.length, 2)
})

test('does not offer a relay continuation for unrelated failures or a later successful answer', async t => {
  const f = fixture(t)
  const { groupId } = await f.service.link(f.service.runtimeId(f.runtime), threadId)
  await assert.rejects(f.service.prepareRelayContinuation(groupId), /INVALID/)
  f.workspace.state.messages.push({ id: 'u', groupId, role: 'user', content: 'Task' },
    { id: 'f', groupId, role: 'system', system: { key: 'system.agentCallFailed', params: { reason: 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED' } } },
    { id: 'a', groupId, role: 'agent', content: 'Done' })
  assert.equal(f.service.quotaExhausted(groupId), false)
})

test('missing native lock file is available and invalid IDs are rejected', async t => {
  const f = fixture(t)
  assert.equal(await nativeWriterBusy(f.runtime, threadId), false)
  await assert.rejects(nativeWriterBusy(f.runtime, '../escape'), /INVALID/)
})
