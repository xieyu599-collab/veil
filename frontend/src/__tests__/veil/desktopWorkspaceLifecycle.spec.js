import { flushPromises, mount } from '@vue/test-utils'
import { h, ref, watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDesktopWorkspaceLifecycle } from '../../composables/useDesktopWorkspaceLifecycle.js'

function snapshot() {
  return { agents: [], groups: [], messages: [], runningGroupIds: [], runs: [] }
}

function mountLifecycle(overrides = {}) {
  const unsubscribers = Array.from({ length: 5 }, () => vi.fn())
  const workspaceApi = {
    defaultDirectory: vi.fn(async () => '/tmp/workspace'),
    get: vi.fn(async () => snapshot()),
    onChanged: vi.fn(() => unsubscribers[0]),
    onOpenGroup: vi.fn(() => unsubscribers[1]),
    onRunEvent: vi.fn(() => unsubscribers[2]),
    onRunFinished: vi.fn(() => unsubscribers[3]),
    ...overrides.workspace,
  }
  const installerApi = {
    onChanged: vi.fn(() => unsubscribers[4]),
    state: vi.fn(async () => ({ phase: 'idle' })),
    ...overrides.installer,
  }
  const dependencies = {
    afterInitialLoad: vi.fn(),
    beforeBoot: vi.fn(),
    defaultDirectory: ref(''),
    handleOpenGroup: vi.fn(),
    handleRunFinished: vi.fn(),
    installer: ref(installerApi),
    installerState: ref({ phase: 'loading' }),
    refreshAgents: vi.fn(async () => {}),
    showError: vi.fn(),
    snapshot: ref(snapshot()),
    workspace: ref(workspaceApi),
    ...overrides.dependencies,
  }
  let lifecycle
  const wrapper = mount({
    setup() {
      lifecycle = useDesktopWorkspaceLifecycle(dependencies)
      return () => h('div')
    },
  })
  return { dependencies, installerApi, lifecycle, unsubscribers, workspaceApi, wrapper }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('desktop workspace lifecycle', () => {
  it('reports painted local content ready while slow Agent discovery continues', async () => {
    vi.useFakeTimers()
    const afterInitialPaint = vi.fn()
    let resolveSnapshot, resolveDiscovery
    const fixture = mountLifecycle({
      workspace: { get: () => new Promise(resolve => { resolveSnapshot = resolve }) },
      dependencies: { afterInitialPaint, afterInitialLoad: vi.fn(() => new Promise(resolve => { resolveDiscovery = resolve })) },
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(afterInitialPaint).not.toHaveBeenCalled()
    resolveSnapshot(snapshot())
    await flushPromises()
    expect(fixture.lifecycle.booting.value).toBe(false)
    expect(fixture.dependencies.afterInitialLoad).toHaveBeenCalledOnce()
    expect(afterInitialPaint).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40)
    expect(afterInitialPaint).toHaveBeenCalledOnce()
    resolveDiscovery()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(40)
    expect(afterInitialPaint).toHaveBeenCalledOnce()
    fixture.wrapper.unmount()
  })

  it('cancels the pending ready notification when the workspace unmounts', async () => {
    vi.useFakeTimers()
    const afterInitialPaint = vi.fn()
    const fixture = mountLifecycle({ dependencies: { afterInitialPaint } })
    await flushPromises()
    fixture.wrapper.unmount()
    await vi.advanceTimersByTimeAsync(100)
    expect(afterInitialPaint).not.toHaveBeenCalled()
  })

  it('handles discovery rejection without leaving startup pending', async () => {
    vi.useFakeTimers()
    const afterInitialPaint = vi.fn(), failure = Error('Agent discovery failed')
    const fixture = mountLifecycle({ dependencies: { afterInitialPaint, afterInitialLoad: () => Promise.reject(failure) } })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(40)
    expect(fixture.dependencies.showError).toHaveBeenCalledWith(failure)
    expect(afterInitialPaint).toHaveBeenCalledOnce()
    fixture.wrapper.unmount()
  })

  it('does not notify readiness after unmount while discovery was pending', async () => {
    vi.useFakeTimers()
    let resolveDiscovery
    const afterInitialPaint = vi.fn()
    const fixture = mountLifecycle({ dependencies: { afterInitialPaint, afterInitialLoad: () => new Promise(resolve => { resolveDiscovery = resolve }) } })
    await flushPromises()
    fixture.wrapper.unmount()
    resolveDiscovery()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(40)
    expect(afterInitialPaint).not.toHaveBeenCalled()
  })

  function streamingSnapshot() {
    return { ...snapshot(), groups: [{ id: 'group-1', agentKinds: ['codex'] }], messages: [{ id: 'root', groupId: 'group-1', role: 'user', content: 'Task' }], runs: [{ runId: 'run-1', groupId: 'group-1', threadRootId: 'root', targetKinds: ['codex'], agentRuns: [] }] }
  }
  function delta(seq, extra = {}) {
    return { runId: 'run-1', agentRunId: 'agent-1', groupId: 'group-1', threadRootId: 'root', agentKind: 'codex', round: 1, seq, type: 'answer_delta', status: 'running', delta: String(seq), ...extra }
  }

  it('keeps receiving text after account and other named status steps finish', async () => {
    vi.useFakeTimers()
    const fixture = mountLifecycle({ workspace: { get: vi.fn(async () => streamingSnapshot()) } })
    await flushPromises()
    const emit = fixture.workspaceApi.onRunEvent.mock.calls[0][0]
    emit(delta(1, { id: 'codex-source-account', type: 'status', status: 'completed', delta: '', title: 'codex_source_account' }))
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns[0].status).toBe('running')
    expect(fixture.dependencies.snapshot.value.runningGroupIds).toContain('group-1')
    emit(delta(2, { delta: 'Visible reply' }))
    await vi.advanceTimersByTimeAsync(32)
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns[0].output).toBe('Visible reply')
    emit(delta(3, { id: 'agent', type: 'status', status: 'completed', delta: '' }))
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns[0].status).toBe('completed')
    fixture.wrapper.unmount()
  })

  it('commits a burst once and flushes all text before a terminal event', async () => {
    vi.useFakeTimers()
    const fixture = mountLifecycle({ workspace: { get: vi.fn(async () => streamingSnapshot()) } })
    await flushPromises()
    const emit = fixture.workspaceApi.onRunEvent.mock.calls[0][0]
    const committed = vi.fn()
    const stop = watch(fixture.dependencies.snapshot, committed, { flush: 'sync' })
    for (let seq = 1; seq <= 20; seq++) emit(delta(seq))
    expect(committed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(32)
    expect(committed).toHaveBeenCalledTimes(1)
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns[0].output).toBe(Array.from({ length: 20 }, (_, i) => i + 1).join(''))
    emit(delta(21, { delta: ' last' }))
    emit(delta(22, { type: 'status', delta: '', status: 'completed' }))
    const agent = fixture.dependencies.snapshot.value.runs[0].agentRuns[0]
    expect(agent.output).toMatch(/20 last$/)
    expect(agent.status).toBe('completed')
    stop()
    fixture.wrapper.unmount()
  })

  it('does not replay buffered deltas after an authoritative snapshot or unmount', async () => {
    vi.useFakeTimers()
    const fixture = mountLifecycle({ workspace: { get: vi.fn(async () => streamingSnapshot()) } })
    await flushPromises()
    const emit = fixture.workspaceApi.onRunEvent.mock.calls[0][0]
    emit(delta(1))
    fixture.workspaceApi.onChanged.mock.calls[0][0](streamingSnapshot())
    await vi.advanceTimersByTimeAsync(40)
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns).toEqual([])
    emit(delta(2))
    fixture.wrapper.unmount()
    await vi.advanceTimersByTimeAsync(40)
    expect(fixture.dependencies.snapshot.value.runs[0].agentRuns).toEqual([])
  })

  it('flushes pending output before delivering the run-finished callback', async () => {
    const fixture = mountLifecycle({ workspace: { get: vi.fn(async () => streamingSnapshot()) } })
    await flushPromises()
    fixture.workspaceApi.onRunEvent.mock.calls[0][0](delta(1))
    fixture.dependencies.handleRunFinished.mockImplementation(() => {
      expect(fixture.dependencies.snapshot.value.runs[0].agentRuns[0].output).toBe('1')
    })
    fixture.workspaceApi.onRunFinished.mock.calls[0][0]({ runId: 'run-1' })
    expect(fixture.dependencies.handleRunFinished).toHaveBeenCalledOnce()
    fixture.wrapper.unmount()
  })

  it('subscribes before reading initial state and releases every listener', async () => {
    const fixture = mountLifecycle()

    expect(fixture.workspaceApi.onChanged.mock.invocationCallOrder[0])
      .toBeLessThan(fixture.workspaceApi.get.mock.invocationCallOrder[0])
    await flushPromises()

    expect(fixture.lifecycle.booting.value).toBe(false)
    expect(fixture.dependencies.defaultDirectory.value).toBe('/tmp/workspace')
    expect(fixture.dependencies.installerState.value).toEqual({ phase: 'idle' })
    expect(fixture.dependencies.afterInitialLoad).toHaveBeenCalledTimes(1)

    fixture.wrapper.unmount()
    for (const unsubscribe of fixture.unsubscribers) {
      expect(unsubscribe).toHaveBeenCalledTimes(1)
    }
  })

  it('finishes boot with the desktop-required state when the bridge is missing', async () => {
    const fixture = mountLifecycle({
      dependencies: {
        installer: ref(null),
        workspace: ref(null),
      },
    })
    await flushPromises()

    expect(fixture.lifecycle.booting.value).toBe(false)
    expect(fixture.lifecycle.bridgeMissing.value).toBe(true)
    expect(fixture.dependencies.afterInitialLoad).not.toHaveBeenCalled()
    fixture.wrapper.unmount()
  })

  it('does not render an event without provenance when the initial workspace read fails', async () => {
    let emitRunEvent = null
    let rejectInitialRead = null
    const initialRead = new Promise((_, reject) => {
      rejectInitialRead = reject
    })
    const fixture = mountLifecycle({
      workspace: {
        get: vi.fn(() => initialRead),
        onRunEvent: vi.fn((callback) => {
          emitRunEvent = callback
          return vi.fn()
        }),
      },
    })

    emitRunEvent({
      runId: 'run-before-snapshot',
      agentRunId: 'agent-before-snapshot',
      groupId: 'group-1',
      agentKind: 'codex',
      round: 1,
      seq: 1,
      type: 'answer_delta',
      delta: 'Untrusted live output',
    })
    expect(fixture.dependencies.snapshot.value).toEqual(snapshot())

    rejectInitialRead(new Error('initial read failed'))
    await flushPromises()

    expect(fixture.dependencies.snapshot.value).toEqual(snapshot())
    expect(fixture.lifecycle.booting.value).toBe(false)
    fixture.wrapper.unmount()
  })

  it('refreshes local Agents when the desktop regains focus after an external install window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-19T08:00:00Z'))
    const fixture = mountLifecycle()
    await flushPromises()

    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fixture.dependencies.refreshAgents).not.toHaveBeenCalled()

    vi.setSystemTime(new Date('2026-08-19T08:00:31Z'))
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fixture.dependencies.refreshAgents).toHaveBeenCalledTimes(1)

    fixture.wrapper.unmount()
    vi.setSystemTime(new Date('2026-08-19T08:01:02Z'))
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fixture.dependencies.refreshAgents).toHaveBeenCalledTimes(1)
  })
})
