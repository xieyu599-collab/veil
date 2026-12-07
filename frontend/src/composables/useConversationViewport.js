import { nextTick, ref, watch } from 'vue'

export function useConversationViewport({
  activeMessages,
  activeRunTopicSignature,
  liveOutputSignature,
  selectedGroupId,
}) {
  const messageFollowLatest = ref(true)
  const messageScroller = ref(null)
  const previousMessageScrollTop = ref(0)
  const showScrollToLatest = ref(false)
  let pendingScroll = null
  function pauseMessageFollow(event) {
    if (event?.type === 'wheel' && event.deltaY >= 0) return
    if (event?.type === 'keydown' && !(['ArrowUp', 'PageUp', 'Home'].includes(event.key) || event.key === ' ' && event.shiftKey)) return
    messageFollowLatest.value = false
    showScrollToLatest.value = true
    previousMessageScrollTop.value = messageScroller.value?.scrollTop || 0
    if (pendingScroll) pendingScroll.force = false
  }

  function handleMessageScroll() {
    const scroller = messageScroller.value
    if (!scroller) return
    const remaining = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
    const atLatest = remaining <= 2
    const movedTowardLatest = scroller.scrollTop > previousMessageScrollTop.value
    if (!atLatest || scroller.scrollTop < previousMessageScrollTop.value) messageFollowLatest.value = false
    else if (messageFollowLatest.value || movedTowardLatest) messageFollowLatest.value = true
    previousMessageScrollTop.value = scroller.scrollTop
    showScrollToLatest.value = !messageFollowLatest.value
  }

  async function scrollToLatest({ force = false, behavior = 'auto' } = {}) {
    if (pendingScroll) {
      pendingScroll.force ||= force
      if (behavior === 'smooth') pendingScroll.behavior = behavior
      return pendingScroll.promise
    }
    const request = { force, behavior }
    pendingScroll = request
    request.promise = performScroll(request)
    return request.promise
  }

  async function performScroll(request) {
    await nextTick()
    pendingScroll = null
    const { force, behavior } = request
    const scroller = messageScroller.value
    if (!scroller || (!force && !messageFollowLatest.value)) return
    if (force) {
      const container = scroller.closest?.('.conversation-pane, .workspace-pane')
      container?.scrollIntoView?.({ block: 'end', inline: 'nearest' })
    }
    const reduceMotion = typeof matchMedia === 'function'
      && matchMedia('(prefers-reduced-motion: reduce)').matches
    const requestedBehavior = behavior === 'smooth' && !reduceMotion ? 'smooth' : 'auto'
    if (requestedBehavior === 'smooth' && typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })
    } else {
      const previousScrollBehavior = scroller.style.scrollBehavior
      scroller.style.scrollBehavior = 'auto'
      scroller.scrollTop = scroller.scrollHeight
      scroller.style.scrollBehavior = previousScrollBehavior
    }
    previousMessageScrollTop.value = scroller.scrollTop
    messageFollowLatest.value = true
    showScrollToLatest.value = false
  }

  function resetMessageViewport() {
    messageFollowLatest.value = true
    previousMessageScrollTop.value = 0
    void scrollToLatest({ force: true })
  }

  watch(() => activeMessages.value.length, () => { void scrollToLatest() })
  if (activeRunTopicSignature) {
    watch(activeRunTopicSignature, value => { if (value) void scrollToLatest({ force: true }) })
  }
  watch(liveOutputSignature, () => { void scrollToLatest() })
  watch(selectedGroupId, () => { resetMessageViewport() }, { flush: 'post' })

  return {
    pauseMessageFollow,
    handleMessageScroll,
    messageScroller,
    resetMessageViewport,
    scrollToLatest,
    showScrollToLatest,
  }
}
