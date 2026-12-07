// Uses the installed local Ollama model and only synthetic source messages.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict')
const { PersonalMemory } = require('../src/workspace/personal-memory.cjs')
const { attachHistory } = require('../src/workspace/history-memory.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-local-memory-'))
const workspace = { storagePath: path.join(root, 'veil-workspace.json'), isGroupBusy: () => false, state: {
  groups: [{ id: 'arm', name: '机械臂项目' }, { id: 'destination', name: '另一个 Agent' }],
  messages: [
    { id: 'choice', groupId: 'arm', role: 'user', content: '机械臂控制器已经确定使用 STM32。之前的 ESP32 方案不再采用。' },
    { id: 'suggestion', groupId: 'arm', role: 'agent', agentKind: 'deepseek-harness', content: '建议增加断线重连功能，目前没有实现。' },
    { id: 'todo', groupId: 'arm', role: 'user', content: '下一步先做 USB 串口掉线后的自动重连测试。请用中文回复我。' },
  ],
} }
const memory = new PersonalMemory({ getWorkspace: () => workspace })
;(async () => {
  const start = Date.now()
  const models = await memory.catalog()
  const model = process.argv[2] || models.find(item => item.id === 'qwen3.5:4b')?.id || models[0]?.id
  assert.ok(model, 'No installed local model')
  await memory.save({ enabled: true, summariesEnabled: true, model, excludedGroupIds: [] })
  await memory.run()
  const result = memory.get()
  assert.equal(result.status, 'idle', 'Local model output must pass source validation')
  assert.equal(result.summaryCount, 1)
  assert.ok(result.summaries[0].summary.trim())
  assert.ok(result.summaries[0].memories.length)
  for (const item of result.summaries[0].memories) {
    if (item.role === 'agent') assert.equal(item.kind, 'note')
  }
  const delivered = attachHistory(workspace, { groupId: 'destination', text: 'STM32 控制器的 USB 串口下一步是什么？' }).text
  assert.match(delivered, /veil-history-context/)
  assert.match(delivered, /STM32/)
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ ...result, elapsedMs: Date.now() - start }, null, 2))
  console.log(JSON.stringify({ status: 'ok', model, elapsedMs: Date.now() - start,
    summaries: result.summaryCount, memories: result.summaries[0].memories.length, directory: root }))
})().catch(error => { console.error(error.stack); process.exitCode = 1 }).finally(() => memory.close())
