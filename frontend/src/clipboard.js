import { desktopApi } from './desktop.js'

function fallbackCopyText(text) {
  if (!document.body || typeof document.execCommand !== 'function') return false
  const focused = document.activeElement
  const inputSelection = typeof focused?.selectionStart === 'number'
    ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null
  const selection = window.getSelection?.()
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : []
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.readOnly = true
  textarea.setAttribute('aria-hidden', 'true')
  Object.assign(textarea.style, { position: 'fixed', top: '-1000px', opacity: '0', pointerEvents: 'none' })
  document.body.appendChild(textarea)
  try {
    textarea.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
    if (focused?.isConnected) {
      focused.focus({ preventScroll: true })
      if (inputSelection) focused.setSelectionRange(...inputSelection)
    }
    if (selection && ranges.length) {
      selection.removeAllRanges()
      for (const range of ranges) selection.addRange(range)
    }
  }
}

export async function copyText(text) {
  if (typeof text !== 'string') throw new Error('LOCAL_CLIPBOARD_TEXT_INVALID')
  const api = desktopApi()
  if (api?.clipboard || api?.isDesktop) {
    if (typeof api.clipboard?.writeText !== 'function') throw new Error('LOCAL_CLIPBOARD_WRITE_FAILED')
    const result = await api.clipboard.writeText(text)
    if (result !== true) throw new Error('LOCAL_CLIPBOARD_WRITE_FAILED')
    return
  }
  // The browser preview retains its own fallback. A failed native desktop copy
  // must surface an error, never silently switch back to browser permissions.
  try {
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return
    }
  } catch { /* Try the browser preview's legacy copy path. */ }
  if (!fallbackCopyText(text)) throw new Error('LOCAL_CLIPBOARD_WRITE_FAILED')
}
