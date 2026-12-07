import { nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useConversationExecution } from '../../composables/useConversationExecution.js'

function fixture(stop) {
  return {
    activeGroup: ref({ id: 'group' }),
    activeRun: ref({ runId: 'run-1' }),
    workspace: ref({ stop }),
    showError: vi.fn(),
  }
}

describe('stopping a conversation run', () => {
  it('shows stopping immediately and holds it until the active run changes', async () => {
    let accept
    const input = fixture(vi.fn(() => new Promise(resolve => { accept = resolve })))
    const execution = useConversationExecution(input)
    const pending = execution.stopRun()
    expect(execution.stoppingRun.value).toBe(true)
    await execution.stopRun()
    expect(input.workspace.value.stop).toHaveBeenCalledTimes(1)
    accept(true)
    await pending
    expect(execution.stoppingRun.value).toBe(true)
    input.activeRun.value = null
    await nextTick()
    expect(execution.stoppingRun.value).toBe(false)
  })

  it('clears the stopping state when the request fails', async () => {
    const error = new Error('stop failed')
    const input = fixture(vi.fn().mockRejectedValue(error))
    const execution = useConversationExecution(input)
    await execution.stopRun()
    expect(execution.stoppingRun.value).toBe(false)
    expect(input.showError).toHaveBeenCalledWith(error)
  })

  it('keeps a stop request isolated and deduplicated across conversation switches', async () => {
    let accept
    const input = fixture(vi.fn(() => new Promise(resolve => { accept = resolve })))
    const execution = useConversationExecution(input)
    const pending = execution.stopRun()
    input.activeGroup.value = { id: 'another-group' }
    input.activeRun.value = { runId: 'another-run' }
    await nextTick()
    expect(execution.stoppingRun.value).toBe(false)
    input.activeGroup.value = { id: 'group' }
    input.activeRun.value = { runId: 'run-1' }
    await nextTick()
    expect(execution.stoppingRun.value).toBe(true)
    await execution.stopRun()
    expect(input.workspace.value.stop).toHaveBeenCalledTimes(1)
    accept(true)
    await pending
  })

  it('clears the stopping state when the run is already finished', async () => {
    const input = fixture(vi.fn().mockResolvedValue(false))
    const execution = useConversationExecution(input)
    await execution.stopRun()
    expect(execution.stoppingRun.value).toBe(false)
  })
})
