import { onBeforeUnmount, onMounted, watch } from 'vue'

export function useConsultationLauncher({ api, activeGroup, selectGroup, draft, nextTick, showError, appendNativeQuote, nativeOpen }) {
  let selection = ''
  let unsubscribe
  watch(() => activeGroup.value?.id, () => { selection = '' })
  function rememberSelection() {
    const selected = window.getSelection()
    if (!selected) return
    if (selected.anchorNode?.parentElement?.closest('.message-row, .message-answer')) selection = selected.isCollapsed ? '' : String(selected).slice(0, 16000)
  }
  async function openConsultation(request, finished) {
    try {
      if (!api.value?.consultation?.open) return
      await api.value.consultation.open({ kind: request.kind, point: request.point,
        ...(request.groupId ? { groupId: request.groupId }
          : { newSession: true, sourceGroupId: activeGroup.value?.id || '', selection }) })
      selection = ''
    } catch (error) { showError(error) }
    finally { finished?.() }
  }
  onMounted(() => {
    document.addEventListener('selectionchange', rememberSelection)
    unsubscribe = api.value?.consultation?.onReference?.(async value => {
      if (!value?.groupId || typeof value.text !== 'string') return
      try {
        selectGroup(value.groupId)
        await nextTick()
        if (activeGroup.value?.id !== value.groupId) return
        const quote = `${value.agent}:\n${value.text.split('\n').map(line => `> ${line}`).join('\n')}`
        if ((nativeOpen ? nativeOpen() : api.value?.harnessSessions?.showNative) && activeGroup.value?.directAgentKind === 'deepseek-harness') {
          if (!appendNativeQuote) throw new Error('HARNESS_QUOTE_UNAVAILABLE')
          await appendNativeQuote(quote)
          return
        }
        draft.value = [draft.value.trimEnd(), quote].filter(Boolean).join('\n\n')
        document.querySelector('.composer-box textarea')?.focus()
      } catch (error) { showError(error) }
    })
  })
  onBeforeUnmount(() => { document.removeEventListener('selectionchange', rememberSelection); unsubscribe?.() })
  return { openConsultation }
}
