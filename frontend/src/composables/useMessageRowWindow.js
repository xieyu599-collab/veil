import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export function useMessageRowWindow({ root, messages, enabled, estimateHeight, initialCount = 20 }) {
  const renderedIds = ref(new Set((messages.value || []).slice(-initialCount).map(message => message.id)))
  const layoutRevision = ref(0)
  const measuredHeights = new Map()
  const rowElements = new Map()
  const inRangeIds = new Set()
  let intersectionObserver
  let resizeObserver
  let mutationObserver

  function isRendered(id) {
    return !enabled.value || typeof IntersectionObserver !== 'function' || renderedIds.value.has(id)
  }

  function rowStyle(message) {
    layoutRevision.value
    if (isRendered(message.id)) return undefined
    const height = measuredHeights.get(message.id) || estimateHeight(message)
    return { minHeight: `${Math.ceil(height)}px` }
  }

  function isPinned(element) {
    if (element.contains(document.activeElement)) return true
    const selection = window.getSelection?.()
    return Boolean(selection && !selection.isCollapsed
      && (element.contains(selection.anchorNode) || element.contains(selection.focusNode)))
  }

  function setRenderedIds(next) {
    const previous = renderedIds.value
    if (previous.size === next.size && [...previous].every(id => next.has(id))) return
    renderedIds.value = next
  }

  function releaseUnpinnedRows() {
    const next = new Set(renderedIds.value)
    for (const id of next) {
      if (inRangeIds.has(id)) continue
      const row = rowElements.get(id)
      if (!row || !isPinned(row)) next.delete(id)
    }
    setRenderedIds(next)
  }

  function observeRows() {
    const rows = root.value?.querySelectorAll('[data-message-id]') || []
    const current = new Set()
    for (const row of rows) {
      const id = row.dataset.messageId
      if (!id) continue
      current.add(id)
      rowElements.set(id, row)
      intersectionObserver?.observe(row)
      resizeObserver?.observe(row)
    }
    for (const [id, row] of rowElements) {
      if (current.has(id)) continue
      intersectionObserver?.unobserve(row)
      resizeObserver?.unobserve(row)
      rowElements.delete(id)
    }
  }

  function resetForMessages() {
    const currentIds = new Set(messages.value.map(message => message.id))
    measuredHeights.forEach((_, id) => { if (!currentIds.has(id)) measuredHeights.delete(id) })
    for (const id of inRangeIds) if (!currentIds.has(id)) inRangeIds.delete(id)
    const next = new Set([...renderedIds.value].filter(id => currentIds.has(id)))
    if (enabled.value && typeof IntersectionObserver === 'function') {
      for (const message of messages.value.slice(-initialCount)) next.add(message.id)
    } else {
      for (const message of messages.value) next.add(message.id)
    }
    setRenderedIds(next)
    void nextTick(observeRows)
  }

  function handleResize() {
    measuredHeights.clear()
    layoutRevision.value += 1
  }

  watch(() => messages.value.map(message => message.id).join('\u0000'), resetForMessages, { flush: 'post' })
  watch(enabled, resetForMessages, { flush: 'post' })

  onMounted(() => {
    if (enabled.value && typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(entries => {
        const next = new Set(renderedIds.value)
        for (const entry of entries) {
          const id = entry.target.dataset.messageId
          if (!id) continue
          if (entry.isIntersecting) {
            inRangeIds.add(id)
            next.add(id)
          } else {
            inRangeIds.delete(id)
            if (!isPinned(entry.target)) next.delete(id)
          }
        }
        setRenderedIds(next)
      }, { rootMargin: '1400px 0px' })
    }
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(entries => {
        let changed = false
        for (const entry of entries) {
          const id = entry.target.dataset.messageId
          if (!id || !isRendered(id)) continue
          const height = entry.borderBoxSize?.[0]?.blockSize || entry.contentRect.height
          if (height > 0 && Math.abs((measuredHeights.get(id) || 0) - height) > 1) {
            measuredHeights.set(id, height)
            changed = true
          }
        }
        if (changed) layoutRevision.value += 1
      })
    }
    if (root.value && typeof MutationObserver === 'function') {
      mutationObserver = new MutationObserver(observeRows)
      mutationObserver.observe(root.value, { childList: true })
    }
    root.value?.addEventListener('focusout', releaseUnpinnedRows)
    document.addEventListener('selectionchange', releaseUnpinnedRows)
    window.addEventListener('resize', handleResize, { passive: true })
    observeRows()
  })

  onBeforeUnmount(() => {
    intersectionObserver?.disconnect()
    resizeObserver?.disconnect()
    mutationObserver?.disconnect()
    rowElements.clear()
    root.value?.removeEventListener('focusout', releaseUnpinnedRows)
    document.removeEventListener('selectionchange', releaseUnpinnedRows)
    window.removeEventListener('resize', handleResize)
  })

  return { isRendered, rowStyle, renderedIds }
}
