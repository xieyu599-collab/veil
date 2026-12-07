const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { runAgent, shutdownAcpSessionRuntime } = require('../../../src/agents/cli/cli-adapters.cjs')
const { releaseIdleAcpSession } = require('../../../src/agents/cli/cli-acp-runner.cjs')
const { executable, readWhenReady } = require('../../support/cli-adapters-test-helpers.cjs')

test('Harness handoff closes only the matching idle ACP process and refuses an active turn', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-handoff-'))
  t.after(async () => { await shutdownAcpSessionRuntime(); fs.rmSync(directory, { recursive:true, force:true }) })
  const sessionId = 'a5076fe4-f75b-402b-a39c-d1e43a5ad47f'
  const cli = executable(directory, 'harness-handoff', `
const fs = require('node:fs')
const input = require('node:readline').createInterface({input:process.stdin})
const sessionId = '${sessionId}'
const send = message => process.stdout.write(JSON.stringify(message) + String.fromCharCode(10))
let hanging
input.on('close', () => { fs.writeFileSync(process.env.VEIL_TEST_CLOSED, 'closed'); process.exit(0) })
input.on('line', line => {
  const message = JSON.parse(line)
  const reply = result => send({jsonrpc:'2.0',id:message.id,result})
  if (message.method === 'initialize') reply({protocolVersion:1,agentCapabilities:{sessionCapabilities:{close:{}}}})
  if (message.method === 'session/new') reply({sessionId})
  if (message.method === 'session/prompt') {
    if (message.params.prompt.some(part => part.text === 'Hold')) {
      hanging = message.id
      fs.writeFileSync(process.env.VEIL_TEST_HOLDING, 'active')
      return
    }
    send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Ready'}}}})
    reply({stopReason:'end_turn'})
  }
  if (message.method === 'session/cancel' && hanging) send({jsonrpc:'2.0',id:hanging,result:{stopReason:'cancelled'}})
  if (message.method === 'session/close') { fs.writeFileSync(process.env.VEIL_TEST_CLOSED + '.session', 'closed'); reply({}) }
})
`)
  const closed = path.join(directory, 'closed')
  const holding = path.join(directory, 'holding')
  const agent = {kind:'deepseek-harness',executable:cli}
  const options = {acpPersistenceKey:'handoff-idle',env:{VEIL_TEST_CLOSED:closed,VEIL_TEST_HOLDING:holding}}
  assert.equal((await runAgent(agent,'Ready',directory,options)).text,'Ready')
  await releaseIdleAcpSession('deepseek-harness','another-session')
  assert.equal(fs.existsSync(closed),false)
  await releaseIdleAcpSession('deepseek-harness',sessionId)
  assert.equal(await readWhenReady(closed),'closed')
  assert.equal(fs.readFileSync(closed + '.session','utf8'),'closed')
  fs.unlinkSync(closed)
  const controller = new AbortController()
  const pending = runAgent(agent,'Hold',directory,{...options,acpPersistenceKey:'handoff-active',signal:controller.signal})
  pending.catch(()=>{})
  await readWhenReady(holding)
  await assert.rejects(releaseIdleAcpSession('deepseek-harness',sessionId),{message:'LOCAL_AGENT_ATTEMPT_RUNNING'})
  assert.equal(fs.existsSync(closed),false)
  controller.abort()
  await assert.rejects(pending,{message:'LOCAL_AGENT_EXECUTION_STOPPED'})
})
