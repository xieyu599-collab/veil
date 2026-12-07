const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { parseAgentAssignments, inspectAgentAssignments, assignmentIsReadOnly } = require('../../src/collaboration/agent-assignments.mjs')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { RunLedger } = require('../../src/runs/run-ledger.cjs')
const { fixture } = require('../support/local-workspace-test-helpers.cjs')

test('task permissions only lower an explicit read-only review; ambiguous or modifying tasks stay writable', () => {
  assert.equal(assignmentIsReadOnly('检查格式，不要修改文件'),true)
  assert.equal(assignmentIsReadOnly('审查并修复问题'),false)
  assert.equal(assignmentIsReadOnly('优化格式'),false)
  assert.equal(assignmentIsReadOnly(''),false)
})

for (const dependent of [false,true]) test(`writer and fixed-input reviewer schedule correctly (dependent=${dependent})`, async t => {
  const { directory, options } = fixture()
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}))
  const file=path.join(directory,'report.docx')
  // An invalid optional projection still provides an immutable input file.
  fs.writeFileSync(file,'original document')
  options.attachmentSupport=()=>({image:4,file:4})
  options.resolveAttachments=async refs=>refs.map(ref=>({...ref,path:file}))
  options.runLedger=new RunLedger({storagePath:path.join(directory,'ledger.json')})
  const starts=[], sandboxes=[]
  let finishWriter, markWriterStarted, writerDone=false
  const writerStarted=new Promise(resolve=>{markWriterStarted=resolve})
  const writerBarrier=new Promise(resolve=>{finishWriter=resolve})
  options.runAgent=async(agent,prompt,_cwd,runOptions)=>{
    starts.push(agent.kind);sandboxes.push([agent.kind,runOptions.sandbox])
    if(agent.kind==='codex') {
      markWriterStarted()
      if(!dependent) await writerBarrier
      fs.writeFileSync(file,'edited document')
      writerDone=true
    } else {
      if(!dependent) {await writerStarted;assert.equal(writerDone,false,'independent review must begin before writer finishes')}
      const fixed=prompt.match(/fixed DOCX ([^;]+);/)
      assert.ok(fixed,'review must reference an actual fixed copy')
      assert.equal(fs.readFileSync(path.join(directory,fixed[1]),'utf8'),dependent?'edited document':'original document')
      finishWriter()
    }
    return {text:`${agent.kind} complete`,sessionRef:`${agent.kind}-session`}
  }
  const workspace=new LocalWorkspace(options)
  t.after(()=>workspace.stopAll());await workspace.refreshAgents()
  const group=workspace.createGroup({name:'Assignments',agentKinds:['codex','hermes'],workdir:directory,allowWrite:true})
  const operation=workspace.sendMessage({groupId:group.id,text:`Codex 修改文档，${dependent?'然后':'同时'}Hermes 审查文档，不要修改`,mode:'manual',protocol:'v4',targetKinds:group.agentKinds,attachments:[{id:'doc',name:'report.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',size:17}]})
  const timeout=setTimeout(finishWriter,10000)
  try {await operation} finally {clearTimeout(timeout)}
  assert.equal(starts.length,2,JSON.stringify(workspace.snapshot().messages.map(m=>[m.role,m.content,m.trace?.status])))
  if(dependent)assert.deepEqual(starts,['codex','hermes'])
  assert.deepEqual(Object.fromEntries(sandboxes),{codex:'workspace-write',hermes:'read-only'})
  const replies=workspace.snapshot().messages.filter(message=>message.role==='agent')
  assert.equal(replies.length,2)
  assert.ok(replies.every(message=>Number.isFinite(message.trace.context.timings.execution)))
})

test('named assignments distinguish parallel work, dependencies and descriptive mentions', () => {
  const kinds = ['codex', 'claude', 'deepseek-harness']
  const plan = parseAgentAssignments('Codex 先修复问题，然后Claude 等它完成后审查，最后由 DeepSeek 总结', kinds)
  assert.deepEqual(plan.map(s => [s.kind, s.dependsOn]), [['codex', []], ['claude', ['codex']], ['deepseek-harness', ['codex', 'claude']]])
  assert.deepEqual(parseAgentAssignments('Codex 检查文件，同时Claude 检查文档', kinds).map(s => s.dependsOn), [[], []])
  assert.equal(parseAgentAssignments('比较 Codex 和 Claude 的方案', kinds), null)
  assert.equal(parseAgentAssignments('Codex 检查文件，然后Codex 总结', kinds), null)
  const screenshot = 'claude 你负责看一下期末文档的格式和范围是不是一致 codex 你负责看看'
  assert.deepEqual(parseAgentAssignments(screenshot, kinds).map(s => [s.kind, s.task]), [
    ['claude', '你负责看一下期末文档的格式和范围是不是一致'], ['codex', '你负责看看'],
  ])
  assert.equal(inspectAgentAssignments('codex', kinds).incomplete, true)
  assert.equal(inspectAgentAssignments('codex 检查代码 claude', kinds).incomplete, true)
  assert.equal(inspectAgentAssignments(screenshot, kinds).incomplete, false)
})

for (const failure of [false, true]) test(`named group tasks preserve predecessor results and block failed dependencies: ${failure}`, async t => {
  const { directory, options } = fixture()
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  options.runLedger = new RunLedger({ storagePath: path.join(directory, 'ledger.json') })
  const calls = []
  options.runAgent = async (agent, prompt) => {
    calls.push({ kind: agent.kind, prompt })
    if (agent.kind === 'codex' && failure) throw Error('synthetic prerequisite failure')
    if (agent.kind === 'hermes') assert.ok(prompt.includes('CODEX_PREDECESSOR_RESULT'))
    return { text: agent.kind === 'codex' ? 'CODEX_PREDECESSOR_RESULT' : 'review complete', sessionRef: `${agent.kind}-session` }
  }
  const workspace = new LocalWorkspace(options)
  t.after(() => workspace.stopAll())
  await workspace.refreshAgents()
  const group = workspace.createGroup({ name: 'Assignments', agentKinds: ['hermes', 'codex', 'workbuddy'], workdir: directory, allowWrite: false })
  await workspace.sendMessage({ groupId: group.id, text: 'Codex 检查文件，然后Hermes 审查结果', mode: 'auto', protocol: 'v4', targetKinds: group.agentKinds })
  assert.deepEqual([...new Set(calls.map(call => call.kind))], failure ? ['codex'] : ['codex', 'hermes'])
  for (const call of calls) assert.ok(call.prompt.includes(`Explicit user assignment for ${call.kind}:`))
  if (!failure) {
    const replies = workspace.snapshot().messages.filter(message => message.role === 'agent')
    assert.equal(replies.length, 2)
    for (const reply of replies) assert.ok(reply.trace.events.some(event => event.title === 'user_assignment' && event.summary))
  }
})
