import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useConversationExecution } from '../../composables/useConversationExecution.js'

function fixture() {
  const input = {
    activeGroup: ref({ id: 'group-1', conversationType: 'direct', directAgentKind: 'codex' }),
    activeRun: ref({ runId: 'run-1', agentRuns: [{ kind: 'codex', status: 'running',
      events: [{ id: 'interaction', type: 'status', title: 'steering_ready' }] }] }),
    workspace: ref({ steer: vi.fn(async () => true) }), draft: ref('Check the failing tests first'),
    composerAttachments: ref([]), sendingGroupIds: ref(new Set()), importingAttachment: ref(false), showError: vi.fn(),
  }
  return { input, execution: useConversationExecution(input) }
}

describe('active Codex instructions', () => {
  it('submits text to the current run and clears the accepted draft', async () => {
    const { input, execution } = fixture()
    input.sendingGroupIds.value = new Set(['group-1'])
    expect(execution.canSteerMessage.value).toBe(true)
    await execution.sendMessage()
    expect(input.workspace.value.steer).toHaveBeenCalledWith('group-1', 'run-1', 'Check the failing tests first')
    expect(input.draft.value).toBe('')
    expect(input.sendingGroupIds.value.has('group-1')).toBe(true)
    expect(execution.steeringMessage.value).toBe(false)
  })

  it('retains the draft if the turn has ended and the native request is rejected', async () => {
    const { input, execution } = fixture()
    input.workspace.value.steer.mockRejectedValue(new Error('LOCAL_AGENT_STEER_UNAVAILABLE'))
    await execution.sendMessage()
    expect(input.draft.value).toBe('Check the failing tests first')
    expect(input.showError).toHaveBeenCalledOnce()
  })

  it('enables steering only for a ready direct Codex turn', async () => {
    const { input, execution } = fixture()
    input.activeRun.value.agentRuns[0].events = []
    expect(execution.canSteerMessage.value).toBe(false)
    await execution.sendMessage()
    expect(input.workspace.value.steer).not.toHaveBeenCalled()
    input.activeGroup.value.conversationType = 'group'
    expect(execution.canSteerMessage.value).toBe(false)
  })

  it('retains a newer draft typed while the instruction is being accepted', async () => {
    const { input, execution } = fixture()
    let accept
    input.workspace.value.steer.mockImplementation(() => new Promise(resolve => { accept = resolve }))
    const pending = execution.sendMessage()
    input.draft.value = 'Another instruction'
    accept(true)
    await pending
    expect(input.draft.value).toBe('Another instruction')
  })
})
