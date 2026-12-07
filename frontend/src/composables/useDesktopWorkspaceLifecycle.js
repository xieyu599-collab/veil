import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { mergeRunEvent, normalizeSnapshot } from '../desktop.js'
import { applyWorkspaceSnapshot } from '../desktop-snapshot.js'

function settleWithin(promise, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs)
    Promise.resolve(promise).then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      },
    )
  })
}

export function useDesktopWorkspaceLifecycle({
  afterInitialLoad,
  afterInitialPaint,
  beforeBoot,
  defaultDirectory,
  handleOpenGroup,
  handleRunFinished,
  installer,
  installerState,
  refreshAgents,
  showError,
  snapshot,
  workspace,
}) {
  const booting = ref(true)
  const bridgeMissing = ref(false)
  let unsubscribeWorkspace = null
  let unsubscribeInstaller = null
  let unsubscribeRunFinished = null
  let unsubscribeRunEvent = null
  let unsubscribeOpenGroup = null
  let lastFocusRefreshAt = 0
  let streamTimer = null
  let pendingRunEvents = []
  let disposed = false, readyFrame = 0

  function flushRunEvents() {
    if (streamTimer !== null) clearTimeout(streamTimer)
    streamTimer = null
    if (!pendingRunEvents.length) return
    const events = pendingRunEvents
    pendingRunEvents = []
    let next = snapshot.value
    for (const event of events) next = mergeRunEvent(next, event)
    if (next !== snapshot.value) snapshot.value = next
  }

  function handleWindowFocus() {
    const now = Date.now()
    if (!workspace.value || now - lastFocusRefreshAt < 30000) return
    lastFocusRefreshAt = now
    void refreshAgents?.()
  }

  function handleRunEvent(event) {
    if (event?.type === 'answer_delta' && !['completed', 'failed', 'stopped', 'cancelled', 'timeout', 'interrupted', 'partial'].includes(event.status)) {
      pendingRunEvents.push(event)
      if (pendingRunEvents.length >= 128) flushRunEvents()
      else if (streamTimer === null) streamTimer = setTimeout(flushRunEvents, 32)
      return
    }
    // Terminal events and authoritative snapshots must never overtake buffered text.
    flushRunEvents()
    const next = mergeRunEvent(snapshot.value, event)
    if (next !== snapshot.value) snapshot.value = next
  }

  async function boot() {
    beforeBoot()
    if (!workspace.value || !installer.value) {
      bridgeMissing.value = true
      booting.value = false
      return
    }
    try {
      unsubscribeWorkspace = workspace.value.onChanged?.((value) => {
        flushRunEvents()
        const next = applyWorkspaceSnapshot(snapshot.value, value)
        if (next) snapshot.value = next
        else void workspace.value.get().then(full => {
          if (disposed) return
          if ((full.snapshotRevision ?? 0) >= (snapshot.value.snapshotRevision ?? 0)) snapshot.value = normalizeSnapshot(full)
        }).catch(showError)
      }) || null
      unsubscribeRunEvent = workspace.value.onRunEvent?.(handleRunEvent) || null
      unsubscribeRunFinished = workspace.value.onRunFinished?.((result) => {
        flushRunEvents()
        handleRunFinished(result)
      }) || null
      unsubscribeOpenGroup = workspace.value.onOpenGroup?.(handleOpenGroup) || null
      unsubscribeInstaller = installer.value.onChanged?.((value) => {
        installerState.value = value
      }) || null
      const [nextSnapshot, nextInstaller, nextDirectory] = await Promise.all([
        settleWithin(workspace.value.get()),
        settleWithin(installer.value.state()),
        settleWithin(workspace.value.defaultDirectory()),
      ])
      if (nextSnapshot) snapshot.value = normalizeSnapshot(nextSnapshot)
      installerState.value = nextInstaller || installerState.value
      defaultDirectory.value = nextDirectory || ''
    } catch (error) {
      showError(error)
    } finally {
      booting.value = false
    }
    if (disposed) return
    // Start discovery immediately, but report readiness only after its catalog
    // updates have settled and Vue has painted them into the initial workspace.
    void Promise.resolve().then(afterInitialLoad).catch(error => { if (!disposed) showError(error) })
    if (afterInitialPaint && !disposed) {
      await nextTick()
      if (disposed) return
      readyFrame = requestAnimationFrame(() => {
        readyFrame = requestAnimationFrame(() => {
          readyFrame = 0
          if (!disposed) void Promise.resolve().then(afterInitialPaint).catch(() => {})
        })
      })
    }
  }

  onMounted(() => {
    lastFocusRefreshAt = Date.now()
    window.addEventListener('focus', handleWindowFocus)
    void boot()
  })

  onBeforeUnmount(() => {
    disposed = true
    if (readyFrame) cancelAnimationFrame(readyFrame)
    if (streamTimer !== null) clearTimeout(streamTimer)
    pendingRunEvents = []
    window.removeEventListener('focus', handleWindowFocus)
    unsubscribeWorkspace?.()
    unsubscribeRunEvent?.()
    unsubscribeInstaller?.()
    unsubscribeRunFinished?.()
    unsubscribeOpenGroup?.()
  })

  return { booting, bridgeMissing }
}
