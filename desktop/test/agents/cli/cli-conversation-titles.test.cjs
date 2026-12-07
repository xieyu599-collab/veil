const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { invocation, runAgent } = require('../../../src/agents/cli/cli-adapters.cjs')
const { executable, waitForCliExit } = require('../../support/cli-adapters-test-helpers.cjs')

test('metadata-only native invocations disable tools, MCP, hooks, persistence and project settings', () => {
  for (const kind of ['claude', 'workbuddy']) {
    const { args } = invocation(kind, 'native', '/empty', '', { metadataOnly: true, sandbox: 'read-only', model: 'native-choice' })
    const value = key => args[args.indexOf(key) + 1]
    assert.equal(value('--tools'), '')
    assert(args.includes('--strict-mcp-config'))
    assert.deepEqual(JSON.parse(value('--mcp-config')), { mcpServers: {} })
    assert.deepEqual(JSON.parse(value('--settings')), { disableAllHooks: true })
    assert(args.includes('--no-session-persistence'))
    assert.equal(value('--setting-sources'), 'user')
    assert.equal(value('--model'), 'native-choice')
    assert.equal(value('--permission-mode'), 'plan')
    assert.equal(args.includes('--resume'), false)
  }
  for (const kind of ['codex', 'kimi', 'hermes', 'deepseek-harness', 'custom-api']) {
    assert.throws(() => invocation(kind, 'native', '/empty', '', { metadataOnly: true, sandbox: 'read-only' }))
  }
  assert.throws(() => invocation('claude', 'native', '/empty', 'real-session', { metadataOnly: true, sandbox: 'read-only' }))
  assert.throws(() => invocation('claude', 'native', '/empty', '', { metadataOnly: true, sandbox: 'workspace-write' }))
})

test('metadata invocations preserve an empty tools argument through the actual Windows launcher', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-title-cli-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const capture = path.join(directory, 'args.json')
  const cli = executable(directory, 'native', `
    require('node:fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify(process.argv.slice(2)))
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'会话命名策略',session_id:'ephemeral'}))
  `)
  const result = await runAgent({ kind: 'claude', executable: cli }, 'Only a title', directory, {
    metadataOnly: true, sandbox: 'read-only', timeoutMs: 3000,
  })
  assert.equal(result.text, '会话命名策略')
  const args = JSON.parse(fs.readFileSync(capture, 'utf8'))
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.equal(args.includes('--resume'), false)
  await waitForCliExit(cli)
})

test('metadata mode fails closed before invoking unsupported native transports', async () => {
  await assert.rejects(runAgent({ kind: 'codex', appServerAvailable: true }, 'title', '/empty', {
    metadataOnly: true, sandbox: 'read-only',
  }), { message: 'LOCAL_AGENT_KIND_UNSUPPORTED' })
})
