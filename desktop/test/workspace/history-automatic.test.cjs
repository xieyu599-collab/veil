const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { fixture } = require('../support/local-workspace-test-helpers.cjs')
const { getHistorySettings, saveHistorySettings } = require('../../src/workspace/history-settings.cjs')
const { attachHistory, recallKinds } = require('../../src/workspace/history-memory.cjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')

function setup(t) {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const workspace = { storagePath: options.storagePath, state: {
    groups: [{ id: 'origin', name: '机械臂' }, { id: 'destination' }, { id: 'private' }],
    messages: [
      { id: 'decision', groupId: 'origin', role: 'user', content: '机械臂选用 ESP32，STM32 仅为备选。' },
      { id: 'noise', groupId: 'origin', role: 'agent', content: '项目下一步继续处理，看看如何做。' },
      { id: 'private', groupId: 'private', role: 'user', content: '机械臂 ESP32 private information' },
    ],
  } }
  return workspace
}
const settings = { groupId: 'destination', enabled: true, groupIds: ['origin'] }
const input = { groupId: 'destination', text: '机械臂下一步怎么做？' }

test('generic explanations do not recall template matches or a different HTTP status', t => {
  const w=setup(t)
  saveHistorySettings(w,settings)
  w.state.messages=[
    {id:'401',groupId:'origin',role:'user',content:'解释服务器401是什么意思'},
    {id:'meaning',groupId:'origin',role:'user',content:'通用性是什么意思'},
    {id:'protocol',groupId:'origin',role:'user',content:'协议转换层是什么意思'},
    {id:'topic',groupId:'destination',role:'user',content:'机械臂选用 ESP32'},
  ]
  for(const text of ['解释服务器405是什么意思','Explain HTTP status code 405','解释一下是什么意思']) {
    const request={groupId:'destination',text}
    assert.equal(attachHistory(w,request),request)
  }
  w.state.messages.push({id:'last-http',groupId:'destination',role:'user',content:'解释服务器405是什么意思'})
  const followup={groupId:'destination',text:'下一步怎么处理'}
  assert.equal(attachHistory(w,followup),followup)
  w.state.messages.push({id:'405',groupId:'origin',role:'agent',content:'服务器返回405，检查HTTP请求方法。'})
  const result=attachHistory(w,{groupId:'destination',text:'解释服务器405是什么意思'}).text
  assert.match(result,/服务器返回405/)
  assert.doesNotMatch(result,/解释服务器401|通用性是什么意思|协议转换层/)
})

test('ambiguous recall follow-ups retain the last explicit Agent until the user changes topic', t => {
  const w = setup(t)
  w.state.groups[0].directAgentKind = 'deepseek-harness'
  w.state.groups[2].directAgentKind = 'codex'
  saveHistorySettings(w, { ...settings, groupIds: ['origin','private'] })
  w.state.messages.push({id:'ask',groupId:'destination',role:'user',content:'你能知道我和 deepseek harness 聊了什么吗？'})
  w.state.messages.push({id:'why',groupId:'destination',role:'user',content:'为什么看不到？'})
  for (const text of ['你现在知道什么', '你能看到什么？', '继续讲这个话题']) {
    assert.deepEqual([...recallKinds(w,'destination',text)], ['deepseek-harness'])
    const result = attachHistory(w,{groupId:'destination',text}).text
    assert.match(result,/"sourceAgent":"deepseek-harness"/)
    assert.doesNotMatch(result,/private information/)
  }
  w.state.messages.push({id:'new',groupId:'destination',role:'user',content:'今天北京天气如何？'})
  assert.equal(recallKinds(w,'destination','你现在知道什么'),null)
  assert.equal(recallKinds(w,'destination','规划新的数据库'),null)
})

test('greetings never recall identical greetings or previous conversation topics', t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  workspace.state.messages.push({ id: 'greeting', groupId: 'origin', role: 'user', content: 'hi hello 你好 谢谢' })
  for (const text of ['hi', 'Hello!', '你好', '谢谢', '好的']) {
    const request = { ...input, text }
    assert.equal(attachHistory(workspace, request), request)
  }
})

test('one-message opt-out leaves automatic recall enabled for the next message', t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  assert.deepEqual(attachHistory(workspace, { ...input, historyContext: false }), input)
  assert.match(attachHistory(workspace, input).text, /选用 ESP32/)
  assert.equal(getHistorySettings(workspace, 'destination').enabled, true)
})

test('Agent overview uses recent user topics from authorized matching Agents only', t => {
  const workspace = setup(t)
  workspace.state.groups[0].directAgentKind = 'deepseek-harness'
  workspace.state.groups[2].directAgentKind = 'codex'
  workspace.state.messages = [
    { id: 'topic', groupId: 'origin', role: 'user', content: '校验机械臂 USB 供电', createdAt: '2026-12-01' },
    { id: 'continuation', groupId: 'origin', role: 'user', content: '继续', createdAt: '2026-12-02' },
    { id: 'answer', groupId: 'origin', role: 'agent', content: '已测得 USB 供电为 5V，需要检查线缆。', createdAt: '2026-12-03' },
    { id: 'wrong', groupId: 'private', role: 'user', content: 'deepseek harness 聊了什么 other Agent', createdAt: '2026-12-04' },
  ]
  saveHistorySettings(workspace, { ...settings, groupIds: ['origin', 'private'] })
  for (const text of ['你知道我和deepseek harness聊了什么吗？', '你能看到我和deepseek的聊天吗', '能访问我们在 DeepSeek 的历史对话吗？', 'What did I discuss with DeepSeek Harness?', 'Can you see my DeepSeek conversations?']) {
    const result = attachHistory(workspace, { ...input, text }).text
    assert.match(result, /校验机械臂 USB 供电/)
    assert.match(result, /"sourceAgent":"deepseek-harness"/)
    assert.match(result, /已测得 USB 供电为 5V/)
    assert.match(result, /"role":"agent"/)
    assert.doesNotMatch(result, /other Agent/)
  }
  saveHistorySettings(workspace, { ...settings, groupIds: ['private'] })
  const request = { ...input, text: 'deepseek harness 聊了什么？' }
  assert.equal(attachHistory(workspace, request), request)
})

test('conversation recall includes replies, respects budgets and reuses authorized scope on continuation', t => {
  const workspace = setup(t)
  workspace.state.groups[0].directAgentKind = 'deepseek-harness'
  workspace.state.messages = [
    { id: 'u1', groupId: 'origin', role: 'user', content: '机械臂连接有什么问题？', createdAt: '2026-12-01' },
    { id: 'a1', groupId: 'origin', role: 'agent', content: '先检查 USB 线缆和 5V 电源。', createdAt: '2026-12-02' },
    { id: 'u2', groupId: 'origin', role: 'user', content: '我已经换了线。', createdAt: '2026-12-03' },
    { id: 'a2', groupId: 'origin', role: 'agent', content: '下一步读取串口日志。' + '长回复'.repeat(4000), createdAt: '2026-12-04' },
    { id: 'hidden', groupId: 'private', role: 'agent', content: 'PRIVATE_NEVER_ATTACH', createdAt: '2026-12-05' },
  ]
  saveHistorySettings(workspace, settings)
  const request = { ...input, text: '我和 DeepSeek 聊了什么？' }
  const attached = attachHistory(workspace, request).text
  assert.match(attached, /先检查 USB/)
  assert.match(attached, /下一步读取串口日志/)
  assert.doesNotMatch(attached, /PRIVATE_NEVER_ATTACH/)
  assert.ok(attached.length <= 20000)
  const rows = JSON.parse(attached.split('\n')[4])
  assert.deepEqual([...new Set(rows.map(r => r.messageId))], ['u1', 'a1', 'u2', 'a2'])
  assert.ok(rows.every(r => r.text.length <= 1200))
  workspace.state.messages.push({ id: 'recall', groupId: 'destination', role: 'user', content: attached })
  assert.match(attachHistory(workspace, { ...input, text: '继续' }).text, /下一步读取串口日志/)
  saveHistorySettings(workspace, { ...settings, enabled: false })
  assert.equal(attachHistory(workspace, { ...input, text: '继续' }).text, '继续')
})

test('authorization persists independently for each destination and rejects invalid scopes', t => {
  const workspace = setup(t)
  assert.deepEqual(getHistorySettings(workspace, 'destination'), { groupId: 'destination', enabled: false, groupIds: [] })
  saveHistorySettings(workspace, settings)
  assert.deepEqual(getHistorySettings({ ...workspace }, 'destination'), settings)
  assert.equal(getHistorySettings(workspace, 'private').enabled, false)
  for (const value of [{ ...settings, groupIds: [] }, { ...settings, groupIds: ['missing'] }, { ...settings, enabled: 'true' }]) {
    assert.throws(() => saveHistorySettings(workspace, value), /HISTORY_SCOPE_INVALID/)
  }
})

test('recall is opt-in, scoped, conservative, and respects the combined text budget', t => {
  const workspace = setup(t)
  assert.equal(attachHistory(workspace, input), input)
  saveHistorySettings(workspace, settings)
  const attached = attachHistory(workspace, input).text
  assert.match(attached, /选用 ESP32/)
  assert.match(attached, /STM32 仅为备选/)
  assert.doesNotMatch(attached, /private information|项目下一步继续处理/)
  for (const text of ['下一步怎么做', 'completely unrelated question', 'ESP32 ' + 'x'.repeat(19990)]) {
    const request = { ...input, text }
    assert.equal(attachHistory(workspace, request), request)
  }
  saveHistorySettings(workspace, { ...settings, enabled: false })
  assert.equal(attachHistory(workspace, input), input)
})

test('bare continuations use only recent user topics and do not revive attached evidence or override a new explicit topic', t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  workspace.state.messages.push({ id: 'recent', groupId: 'destination', role: 'user',
    content: '机械臂 ESP32 的连接测试\n\n<veil-history-context>\nUNRELATED_PRIVATE_HINT\n</veil-history-context>' })
  workspace.state.messages.push(...['接着做', '下一步', 'continue'].map((content, i) => ({ id: 'follow-' + i, groupId: 'destination', role: 'user', content })))
  for (const text of ['接着做', '下一步怎么办？', 'continue']) {
    const result = attachHistory(workspace, { groupId: 'destination', text }).text
    assert.ok(result.startsWith(text))
    assert.match(result, /选用 ESP32/)
    assert.doesNotMatch(result, /UNRELATED_PRIVATE_HINT/)
  }
  for (const text of ['', '   ', 'continue RISC99', 'completely unrelated question']) {
    const request = { groupId: 'destination', text }
    assert.equal(attachHistory(workspace, request), request)
  }
  saveHistorySettings(workspace, { ...settings, enabled: false })
  assert.equal(attachHistory(workspace, { groupId: 'destination', text: '接着做' }).text, '接着做')
})

test('updates and deletes are reflected, including removal of an entire authorized conversation', t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  assert.match(attachHistory(workspace, input).text, /ESP32/)
  workspace.state.messages[0].content = '机械臂现在确定使用 STM32。'
  assert.doesNotMatch(attachHistory(workspace, input).text, /ESP32/)
  workspace.state.messages = []
  assert.equal(attachHistory(workspace, input), input)
  workspace.state.groups = workspace.state.groups.filter(group => group.id !== 'origin')
  assert.deepEqual(getHistorySettings(workspace, 'destination').groupIds, [])
  assert.equal(attachHistory(workspace, input), input)
})

test('normal sends automatically include sources, and disabling recall affects subsequent sends', async t => {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const calls = []
  options.runAgent = async (_agent, prompt) => { calls.push(prompt); return { text: 'Done', outcome: 'completed' } }
  const workspace = new LocalWorkspace(options)
  await workspace.refreshAgents()
  const group = name => workspace.createGroup({ name, agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex' })
  const origin = group('Origin'), destination = group('Destination')
  workspace.addMessage(origin.id, 'user', 'Unique ESP32 decision')
  saveHistorySettings(workspace, { groupId: destination.id, enabled: true, groupIds: [origin.id] })
  await workspace.sendMessage({ groupId: destination.id, text: 'Continue ESP32', targetKinds: ['codex'], mode: 'manual' })
  assert.match(calls[0], /Unique ESP32 decision/)
  const saved = workspace.state.messages.find(message => message.groupId === destination.id && message.role === 'user')
  assert.match(saved.content, /"messageId"/)
  await workspace.sendMessage({ groupId: destination.id, text: 'Skip ESP32', historyContext: false, targetKinds: ['codex'], mode: 'manual' })
  const skipped = workspace.state.messages.filter(m => m.groupId === destination.id && m.role === 'user').at(-1)
  assert.equal(skipped.memoryRecallDisabled, true)
  const reloaded = new LocalWorkspace(options)
  assert.equal(reloaded.state.messages.find(m => m.id === skipped.id).memoryRecallDisabled, true)
  const other = group('Other')
  await workspace.sendMessage({ groupId: other.id, text: 'ESP32', targetKinds: ['codex'], mode: 'manual' })
  assert.doesNotMatch(calls.at(-1), /Unique ESP32 decision/)
  workspace.addMessage(origin.id, 'user', 'Fresh STM32 secret detail')
  saveHistorySettings(workspace, { groupId: destination.id, enabled: false, groupIds: [origin.id] })
  await workspace.sendMessage({ groupId: destination.id, text: 'Continue STM32', targetKinds: ['codex'], mode: 'manual' })
  assert.doesNotMatch(calls.at(-1), /Fresh STM32 secret detail/)
  assert.equal(workspace.state.messages.filter(m => m.groupId === destination.id && m.role === 'user').at(-1).content, 'Continue STM32')
})

test('interactive steering attaches automatic history and stores exactly the transmitted text', async t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  const group = { id: 'destination', conversationType: 'direct', directAgentKind: 'codex' }
  const sent = []
  const active = { agentController: { signal: { aborted: false }, interactive: { steer: async text => sent.push(text) } } }
  workspace.getGroup = () => group
  workspace.activeRuns = new Map([[group.id, {
    runId: 'run', agentControllers: new Map([['codex', active]]), threadRootId: 'root',
  }]])
  const stored = []
  workspace.addMessage = (_groupId, _role, text) => { stored.push(text); return { id: 'steered' } }
  workspace.emitChanged = () => {}
  await LocalWorkspace.prototype.steer.call(workspace, group.id, 'run', input.text)
  assert.match(sent[0], /ESP32/)
  assert.deepEqual(stored, sent)
})

test('delivery summaries retain the exact attached history audit', t => {
  const workspace = setup(t)
  saveHistorySettings(workspace, settings)
  const attached = attachHistory(workspace, input).text
  workspace.state.messages.push({ id: 'task-message', groupId: 'destination', role: 'user', content: attached })
  workspace.state.deliveryTasks = [{
    groupId: 'destination', brief: { title: 'Task', goal: 'Continue', criteria: [] },
    attempts: [{ messageId: 'task-message', input: input.text }],
  }]
  const { workspaceSnapshot } = require('../../src/workspace/local-workspace-state.cjs')
  const snapshot = workspaceSnapshot({ ...workspace, detectedAgents: [], preparingRuns: new Map(), activeRuns: new Map() })
  const rendered = snapshot.messages.find(message => message.id === 'task-message')
  assert.match(rendered.content, /Task/)
  assert.match(rendered.content, /"messageId":"decision"/)
})
