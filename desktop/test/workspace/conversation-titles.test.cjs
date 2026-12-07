const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { provisionalTitle, localSummary, generatedTitle, normalizeAutoTitle } = require('../../src/workspace/conversation-titles.cjs')
const { fixture, deferred } = require('../support/local-workspace-test-helpers.cjs')
const tick = () => new Promise(resolve => setImmediate(resolve))
async function until(check) {
  for (let i = 0; i < 150; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw Error('Title task did not settle')
}
async function setup(t, generateTitle) {
  const f = fixture()
  if (generateTitle) f.options.generateConversationTitle = generateTitle
  const w = new LocalWorkspace(f.options)
  await w.refreshAgents()
  t.after(async () => { await w.stopAll(); fs.rmSync(f.directory, { recursive: true, force: true }) })
  const create = (extra = {}) => w.createGroup({ name: 'New conversation', autoTitle: true,
    conversationType: 'direct', directAgentKind: 'workbuddy', agentKinds: ['workbuddy'], workdir: f.directory, ...extra })
  const send = (group, text = '请帮我优化会话的命名逻辑，先讨论') => w.sendMessage({ groupId: group.id, text, targetKinds: group.agentKinds })
  return { ...f, w, create, send }
}

test('first sentence naming removes Markdown, handles Unicode and ignores greetings', () => {
  assert.equal(provisionalTitle('## **修复弹层重叠**。保持草稿'), '修复弹层重叠')
  assert.equal(provisionalTitle('[修复排版](https://example.com)\n保持顺滑'), '修复排版 保持顺滑')
  for (const text of ['开始', '开始修改！', '你好', 'OK', 'continue', '![图片](local)', '```js\nthrow 1\n```']) assert.equal(provisionalTitle(text), '', text)
  assert.equal(provisionalTitle('😀'.repeat(30) + '修复'), '😀'.repeat(28) + '…')
  assert.equal(localSummary('请帮我优化会话的命名逻辑，先讨论'), '优化会话的命名逻辑')
  assert(!provisionalTitle('配置 sk-abcdefghijklmnop1234').includes('abcdefghijklmnop'))
})

test('untrusted generated titles are bounded and must be plain one-line text', () => {
  assert.equal(generatedTitle('“会话标题自动总结”'), '会话标题自动总结')
  for (const title of ['# Header', '```bad```', '标题\n解释', 'a'.repeat(33), 'https://example.com', 'sk-abcdefghijklmnop1234', '开始', '<script>']) assert.equal(generatedTitle(title), '', title)
  assert.equal(normalizeAutoTitle({ version: 1, state: 'anything' }), null)
  assert.equal(normalizeAutoTitle({ version: 1, state: 'complete' }), null)
})

test('new conversations name immediately, defer generic input, and persist across restart', async t => {
  const { w, create, options } = await setup(t)
  const group = create()
  w.addMessage(group.id, 'user', '开始')
  assert.equal(group.name, 'New conversation')
  assert.equal(group.autoTitle.state, 'pending')
  w.addMessage(group.id, 'user', '## 修复弹层重叠。保留草稿')
  assert.equal(group.name, '修复弹层重叠')
  const loaded = new LocalWorkspace(options)
  assert.deepEqual(loaded.getGroup(group.id).autoTitle, group.autoTitle)
  assert.equal(loaded.getGroup(group.id).name, '修复弹层重叠')
  await loaded.stopAll()
})

test('a failed user-message preparation rolls back its provisional title', async t => {
  const { w, create } = await setup(t)
  const group = create()
  const time = group.updatedAt
  const message = w.addMessage(group.id, 'user', '错误的首次输入')
  assert.equal(group.autoTitle.state, 'provisional')
  w.conversations.rollbackAddedMessage(group.id, message.id, time)
  assert.equal(group.name, 'New conversation')
  assert.equal(group.autoTitle.state, 'pending')
  w.addMessage(group.id, 'user', '真正的首次输入')
  assert.equal(group.name, '真正的首次输入')
})

test('legacy, explicitly named and linked native conversations retain their names', async t => {
  let calls = 0
  const { w, create } = await setup(t, async () => { calls++; return { text: '覆盖' } })
  const manual = create({ autoTitle: false, name: '手动名字' })
  w.addMessage(manual.id, 'user', '修复标题')
  w.titles.finished({ groupId: manual.id, status: 'completed', runId: 'run' })
  const linked = create()
  linked.harnessSessionId = 'session-123'
  w.addMessage(linked.id, 'user', '修复标题')
  w.titles.finished({ groupId: linked.id, status: 'completed', runId: 'run' })
  const old = create({ autoTitle: false, name: '旧会话' })
  w.addMessage(old.id, 'user', '新的问题')
  await tick()
  assert.equal(manual.name, '手动名字')
  assert.equal(linked.name, 'New conversation')
  assert.equal(old.name, '旧会话')
  assert.equal(calls, 0)
})

test('first completed response generates one background title without messages or session changes', async t => {
  const pending = deferred(), requests = []
  const { w, create, send } = await setup(t, request => { requests.push(request); return pending.promise })
  const group = create()
  await send(group)
  await until(() => requests.length === 1)
  const updatedAt = group.updatedAt, messages = JSON.stringify(w.state.messages), sessions = JSON.stringify(w.state.sessions)
  assert.equal(group.name, '请帮我优化会话的命名逻辑，先讨论')
  assert.notEqual(requests[0].workdir, group.workdir)
  assert.equal(fs.readdirSync(requests[0].workdir).length, 0)
  assert(requests[0].prompt.includes('workbuddy reply'))
  w.now = () => '2026-11-14T00:00:00.000Z'
  pending.resolve({ text: '会话标题自动总结' })
  await until(() => !w.titles.active)
  assert.equal(group.name, '会话标题自动总结')
  assert.equal(group.updatedAt, updatedAt)
  assert.equal(JSON.stringify(w.state.messages), messages)
  assert.equal(JSON.stringify(w.state.sessions), sessions)
  assert.equal(fs.existsSync(requests[0].workdir), false)
  await send(group, '再补充一个问题')
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(group.name, '会话标题自动总结')
})

test('manual rename wins over a late title even when its name is unchanged', async t => {
  const pending = deferred()
  const { w, create, send } = await setup(t, () => pending.promise)
  const group = create()
  await send(group)
  await until(() => !!w.titles.active)
  const name = group.name
  w.updateGroup(group.id, { name })
  pending.resolve({ text: '迟到的名字' })
  await until(() => !w.titles.active)
  assert.equal(group.name, name)
  assert.equal(group.autoTitle, undefined)
})

test('editing unrelated settings does not disable automatic naming', async t => {
  const { w, create } = await setup(t)
  const group = create()
  w.updateGroup(group.id, { name: group.name, topic: 'new topic', allowWrite: false })
  assert.equal(group.autoTitle.state, 'pending')
})

test('a new foreground message aborts background naming immediately', async t => {
  const pending = deferred(), requests = []
  const { w, create, send } = await setup(t, request => { requests.push(request); return pending.promise })
  const group = create()
  await send(group)
  await until(() => requests.length === 1)
  const next = send(group, '继续优化流畅度')
  assert.equal(requests[0].signal.aborted, true)
  await next
  pending.resolve({ text: '不应覆盖' })
  await until(() => !w.titles.active)
  assert.notEqual(group.name, '不应覆盖')
  assert.equal(requests.length, 1)
})

test('timeouts and invalid model output fall back locally without retries', async t => {
  let calls = 0
  const { w, create, send } = await setup(t, async () => { calls++; return new Promise(() => {}) })
  w.titles.timeoutMs = 15
  const group = create()
  await send(group)
  await until(() => group.autoTitle.state === 'complete')
  assert.equal(group.name, '优化会话的命名逻辑')
  await send(group, '继续')
  await tick()
  assert.equal(calls, 1)
})

test('model failure or malformed output stays local and never replaces the actual answer', async t => {
  let calls = 0
  const { w, create, send } = await setup(t, async () => {
    if (++calls === 1) throw Error('native quota unavailable')
    return { text: '标题\n额外解释' }
  })
  for (let i = 0; i < 2; i++) {
    const group = create()
    await send(group)
    await until(() => group.autoTitle.state === 'complete')
    assert.equal(group.name, '优化会话的命名逻辑')
    assert(w.state.messages.some(message => message.groupId === group.id && message.content.includes('workbuddy reply')))
  }
  assert.equal(calls, 2)
})

test('shutdown cancels the optional task and ignores its eventual result', async t => {
  const pending = deferred(), requests = []
  const { w, create, send } = await setup(t, request => { requests.push(request); return pending.promise })
  const group = create()
  await send(group)
  await until(() => requests.length === 1)
  const name = group.name
  await w.stopAll()
  assert.equal(requests[0].signal.aborted, true)
  pending.resolve({ text: '退出后不应改名' })
  await until(() => !w.titles.active)
  assert.equal(group.name, name)
})

test('model attempts are durable and are not repeated after restart', async t => {
  const { w, create, send, options } = await setup(t, async () => ({ text: '稳定的标题' }))
  const group = create()
  await send(group)
  await until(() => group.autoTitle.state === 'complete')
  let calls = 0
  options.generateConversationTitle = async () => { calls++; return { text: '重复请求' } }
  const loaded = new LocalWorkspace(options)
  await loaded.refreshAgents()
  await loaded.sendMessage({ groupId: group.id, text: '继续', targetKinds: ['workbuddy'] })
  await tick()
  assert.equal(calls, 0)
  assert.equal(loaded.getGroup(group.id).name, '稳定的标题')
  await loaded.stopAll()
})

test('deletion and shutdown discard queued or late titles', async t => {
  const pending = deferred()
  const { w, create, send } = await setup(t, () => pending.promise)
  const group = create()
  await send(group)
  await until(() => !!w.titles.active)
  w.deleteGroup(group.id)
  pending.resolve({ text: '迟到的名字' })
  await until(() => !w.titles.active)
  assert(!w.state.groups.some(item => item.id === group.id))
  assert.equal(w.titles.queue.size, 0)
})

test('unsupported native no-tool modes use a local summary and never another Agent', async t => {
  let calls = 0
  const { w, create, send } = await setup(t, async () => { calls++; return { text: '不应该调用' } })
  const group = create({ directAgentKind: 'codex', agentKinds: ['codex'] })
  await send(group)
  await until(() => group.autoTitle.state === 'complete')
  assert.equal(group.name, '优化会话的命名逻辑')
  assert.equal(calls, 0)
})

test('group replies are named once after completion and title jobs wait for foreground work', async t => {
  const requests = []
  const { w, create, send } = await setup(t, async request => { requests.push(request); return { text: '多人讨论的命名策略' } })
  const group = create({ conversationType: 'group', agentKinds: ['workbuddy', 'codex'] })
  await send(group)
  await until(() => group.autoTitle.state === 'complete')
  assert(requests.length <= 1)
  assert.equal(w.state.messages.filter(message => message.role === 'agent').length, 2)
  const other = create()
  const question = w.addMessage(other.id, 'user', '优化性能')
  w.addMessage(other.id, 'agent', '可以优化', 'workbuddy', '', null, { trace: { runId: 'run-pending', agentRunId: 'a', round: 1 } })
  w.preparingRuns.set('busy', {})
  w.titles.finished({ groupId: other.id, status: 'completed', runId: 'run-pending' })
  await tick()
  assert.equal(other.autoTitle.messageId, question.id)
  assert.equal(other.autoTitle.attempted, undefined)
  w.preparingRuns.delete('busy')
  w.titles.schedule()
  await until(() => other.autoTitle.state === 'complete')
})
