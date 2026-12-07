import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { automaticReplySplits, boundedReplySplit } from '../parallelReplyLayout.js'

export function useParallelReplyLayout({ entries, enabled, viewport, contextKey }) {
  const splits = ref({ x: 0.5, y: 0.5 })
  const mode = ref('auto')
  const emphasizedKind = ref('')
  const dragging = ref(false)
  let pendingAutomatic = null
  let readingUntil = 0
  let readingTimer = null
  let drag = null
  let frame = null
  let pendingRatio = null
  const automatic = computed(() => automaticReplySplits(entries.value.map(entry => entry.priority)))
  const layoutStyle = computed(() => enabled.value ? {
    '--reply-split-x': splits.value.x,
    '--reply-split-y': splits.value.y,
    gridTemplateColumns: `minmax(0, ${splits.value.x}fr) minmax(0, ${1 - splits.value.x}fr)`,
    gridTemplateRows: entries.value.length > 2
      ? `minmax(0, ${splits.value.y}fr) minmax(0, ${1 - splits.value.y}fr)` : 'minmax(0, 1fr)',
  } : {})

  function constrain(next) {
    const rect = viewport.value?.getBoundingClientRect()
    return {
      x: boundedReplySplit(next.x, rect?.width || 0, 30, 240),
      y: boundedReplySplit(next.y, rect?.height || 0, 16, 104),
    }
  }
  function selectedText() {
    const selection = window.getSelection?.()
    return selection && !selection.isCollapsed && viewport.value?.contains(selection.anchorNode)
  }
  function clearReadingTimer() {
    if (readingTimer !== null) clearTimeout(readingTimer)
    readingTimer = null
  }
  function applyAutomatic() {
    clearReadingTimer()
    if (mode.value !== 'auto' || !enabled.value || !pendingAutomatic) return
    if (Date.now() < readingUntil || selectedText()) {
      readingTimer = setTimeout(applyAutomatic, Math.max(100, readingUntil - Date.now(), selectedText() ? 1200 : 0))
      return
    }
    splits.value = constrain(pendingAutomatic)
    pendingAutomatic = null
  }
  function pauseReading() { readingUntil = Date.now() + 1400 }
  function reset() {
    cancelDrag()
    clearReadingTimer()
    mode.value = 'auto'
    emphasizedKind.value = ''
    readingUntil = 0
    pendingAutomatic = automatic.value
    // Explicit reset is allowed even while text remains selected.
    splits.value = constrain(pendingAutomatic)
    pendingAutomatic = null
  }
  function emphasize(kind) {
    if (!enabled.value) return
    if (mode.value === 'emphasis' && emphasizedKind.value === kind) { reset(); return }
    const index = entries.value.findIndex(entry => entry.kind === kind)
    if (index < 0) return
    clearReadingTimer()
    mode.value = 'emphasis'
    emphasizedKind.value = kind
    splits.value = constrain({
      x: entries.value.length === 3 && index === 2 ? 0.5 : index % 2 === 0 ? 0.67 : 0.33,
      y: index < 2 ? 0.72 : 0.28,
    })
  }
  function flushDrag() {
    frame = null
    if (!drag || pendingRatio === null) return
    splits.value = constrain({ ...splits.value, [drag.axis]: pendingRatio })
    pendingRatio = null
  }
  function startDrag(axis, event) {
    if (!enabled.value || (event.button != null && event.button !== 0)) return
    const rect = viewport.value?.getBoundingClientRect()
    if (!rect?.width || !rect?.height) return
    event.preventDefault()
    clearReadingTimer()
    drag = { axis, rect, target: event.currentTarget, pointerId: event.pointerId,
      before: { ...splits.value }, mode: mode.value, kind: emphasizedKind.value }
    mode.value = 'manual'
    emphasizedKind.value = ''
    dragging.value = true
    drag.target.setPointerCapture?.(event.pointerId)
  }
  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return
    const horizontal = drag.axis === 'x'
    const size = horizontal ? drag.rect.width : drag.rect.height
    const gap = horizontal ? 30 : 16
    const position = horizontal ? event.clientX - drag.rect.left : event.clientY - drag.rect.top
    pendingRatio = (position - gap / 2) / Math.max(1, size - gap)
    if (frame === null) frame = requestAnimationFrame(flushDrag)
  }
  function releaseDrag() {
    const previous = drag
    drag = null
    dragging.value = false
    if (previous?.target.hasPointerCapture?.(previous.pointerId)) previous.target.releasePointerCapture(previous.pointerId)
  }
  function finishDrag(event) {
    if (!drag || (event?.pointerId != null && event.pointerId !== drag.pointerId)) return
    if (frame !== null) cancelAnimationFrame(frame)
    flushDrag()
    releaseDrag()
  }
  function cancelDrag() {
    if (!drag) return
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    pendingRatio = null
    splits.value = drag.before
    mode.value = drag.mode
    emphasizedKind.value = drag.kind
    releaseDrag()
  }
  function resizeByKey(axis, event) {
    const negative = axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
    const positive = axis === 'x' ? 'ArrowRight' : 'ArrowDown'
    if (![negative, positive, 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    mode.value = 'manual'
    emphasizedKind.value = ''
    const value = event.key === 'Home' ? 0 : event.key === 'End' ? 1
      : splits.value[axis] + (event.key === negative ? -1 : 1) * (event.shiftKey ? 0.1 : 0.03)
    splits.value = constrain({ ...splits.value, [axis]: value })
  }
  function resized() {
    if (mode.value === 'auto') { pendingAutomatic = automatic.value; applyAutomatic() }
    else splits.value = constrain(splits.value)
  }
  watch(() => entries.value.map(entry => entry.priority).join(','), () => {
    pendingAutomatic = automatic.value
    applyAutomatic()
  }, { immediate: true, flush: 'post' })
  watch(contextKey, reset, { flush: 'post' })
  watch(enabled, value => { if (value) resized(); else cancelDrag() }, { flush: 'post' })
  onBeforeUnmount(() => { cancelDrag(); clearReadingTimer() })
  return { splits, mode, emphasizedKind, dragging, layoutStyle, pauseReading, reset, emphasize,
    startDrag, moveDrag, finishDrag, cancelDrag, resizeByKey, resized }
}
