const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { LocalWorkspace } = require('../../src/workspace/local-workspace.cjs')
const { RunLedger } = require('../../src/runs/run-ledger.cjs')
const { failedAgentProcessError } = require('../../src/agents/cli/cli-process-support.cjs')
const { fixture } = require('../support/local-workspace-test-helpers.cjs')

for (const [code, diagnostic] of [
  ['LOCAL_AGENT_SAFETY_BLOCKED', 'This request was blocked by our safety systems. Reason: Potentially unintended activity.'],
  ['LOCAL_AGENT_HISTORY_INCOMPLETE', 'Custom tool call output is missing for call id: call_example'],
]) {
  test(`${code} preserves native sessions and settles a write-capable turn without retry gates`, { timeout: 10000 }, async t => {
    const { directory, options } = fixture()
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
    const ledger = new RunLedger({ storagePath: path.join(directory, 'ledger.json') })
    options.runLedger = ledger
    let attempts = 0
    options.runAgent = async (_agent, _prompt, _workdir, runOptions) => {
      attempts++
      await runOptions.onSessionRef?.('original-thread')
      throw failedAgentProcessError(diagnostic, { kind: 'codex', sessionRef: 'original-thread' })
    }
    options.retrySleep = async () => assert.fail('terminal failures must not back off')
    const workspace = new LocalWorkspace(options)
    await workspace.refreshAgents()
    const group = workspace.createGroup({ name: 'Terminal failure', agentKinds: ['codex'],
      conversationType: 'direct', directAgentKind: 'codex', workdir: directory, allowWrite: true })
    workspace.resetAgentSession = () => assert.fail('native history must not be reset')
    workspace.requestHumanGate = () => assert.fail('terminal failures must not create retry gates')
    await workspace.sendMessage({ groupId: group.id, text: 'Check the project', targetKinds: ['codex'] })
    assert.equal(attempts, 1)
    const failure = workspace.snapshot().messages.find(message => message.system?.key === 'system.agentCallFailed')
    assert.ok(failure)
    assert.equal(failure.system.params.reason, code)
    assert.equal(failure.trace.context.failureCode, code)
    assert.equal(failure.trace.status, 'failed')
    assert.equal(workspace.activeRuns.has(group.id), false)
    const restored = new LocalWorkspace(options)
    assert.equal(restored.snapshot().messages.find(message => message.id === failure.id).trace.context.failureCode, code)
    assert.ok(Object.values(restored.state.sessions).includes('original-thread'))
  })
}

test('a queued retry control cannot replay or rotate a safety-blocked attempt', async () => {
  const { recoveryMethods } = require('../../src/workspace/local-workspace-auto-runner-recovery.cjs')
  const result = await recoveryMethods.controlAfterFailure.call({
    consumeAgentControl: () => ({ action: 'retry' }),
    prepareRetry: () => assert.fail('must not prepare a safety-blocked replay'),
  }, {}, 'codex', {}, failedAgentProcessError('', { codexErrorInfo: 'misalignment_policy_violation' }))
  assert.equal(result, null)
})
