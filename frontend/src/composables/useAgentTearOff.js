import { computed, nextTick, onBeforeUnmount, shallowRef } from 'vue'

export function useAgentTearOff(open) {
  const preview = shallowRef(null), menu = shallowRef(null)
  let drag = null, nextPoint, previewElement, suppressUntil = 0, pendingTimer, pendingToken
  function positionPreview() {
    if (!previewElement || !nextPoint) return
    const x = Math.max(8, Math.min(nextPoint.x + 16, innerWidth - 244))
    const y = Math.max(8, Math.min(nextPoint.y + 16, innerHeight - 148))
    // Moving the ghost must not invalidate the sidebar's reactive render tree.
    previewElement.style.transform = `translate3d(${x}px, ${y}px, 0)`
    previewElement.style.visibility = 'visible'
  }
  function setPreviewElement(element) { previewElement = element; positionPreview() }
  const menuStyle = computed(() => menu.value ? {
    left: `${Math.max(8, Math.min(menu.value.x, innerWidth - 230))}px`,
    top: `${Math.max(8, Math.min(menu.value.y, innerHeight - 112))}px`,
  } : {})
  function clearPreview() {
    clearTimeout(pendingTimer)
    pendingToken = null
    preview.value = null
    nextPoint = null
  }
  function clearDrag(keepPreview = false) {
    const previous = drag
    drag = null
    previous?.target.removeEventListener('lostpointercapture', cancel)
    if (previous?.target.hasPointerCapture?.(previous.id)) previous.target.releasePointerCapture(previous.id)
    if (!keepPreview) clearPreview()
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', escape)
    window.removeEventListener('blur', cancel)
    document.body.classList.remove('agent-tearing-off')
  }
  function cancel() { if (drag?.moved) suppressUntil = Date.now() + 350; clearDrag() }
  function escape(event) { if (event.key === 'Escape') { event.preventDefault(); cancel(); closeMenu() } }
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 10) return
    event.preventDefault()
    if (!drag.moved) {
      drag.moved = true
      document.body.classList.add('agent-tearing-off')
      preview.value = { agent: drag.agent, title: drag.title, groupId: drag.groupId, pending: false }
    }
    nextPoint = { x: event.clientX, y: event.clientY }
    // Chromium coalesces pointer moves for painting. Writing only transform
    // here avoids adding another animation-frame wait to the input path.
    positionPreview()
  }
  function end(event) {
    if (!drag || event.pointerId !== drag.id) return
    const request = drag.moved && event.clientX > drag.sidebarRight + 24
      ? { kind: drag.agent.kind, ...(drag.groupId ? { groupId: drag.groupId } : {}), point: { x: event.screenX, y: event.screenY } } : null
    if (drag.moved) suppressUntil = Date.now() + 350
    if (!request) { clearDrag(); return }
    nextPoint = { x: event.clientX, y: event.clientY }
    positionPreview()
    clearDrag(true)
    preview.value = { ...preview.value, pending: true }
    const token = pendingToken = Symbol('opening')
    const finish = () => { if (pendingToken === token) { clearPreview(); window.removeEventListener('keydown', escape) } }
    // Keep a stable landing card until the native window confirms its first
    // usable screen. A stale request must never dismiss a newer drag.
    pendingTimer = setTimeout(finish, 16000)
    window.addEventListener('keydown', escape)
    try { void Promise.resolve(open(request)).then(finish, finish) } catch { finish() }
  }
  function start(event, agent, group) {
    if ((!agent.ready && !group) || event.button !== 0 || event.pointerType === 'touch') return
    closeMenu(); clearDrag()
    drag = { id: event.pointerId, target: event.currentTarget, x: event.clientX, y: event.clientY,
      sidebarRight: event.currentTarget.closest('.sidebar').getBoundingClientRect().right, agent,
      groupId: group?.id, title: group?.name, moved: false }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', cancel)
    event.currentTarget.addEventListener('lostpointercapture', cancel)
  }
  function click(event) { if (Date.now() < suppressUntil) { event.preventDefault(); event.stopImmediatePropagation() } }
  function closeMenu(restoreFocus = false) {
    const target = menu.value?.target
    menu.value = null
    window.removeEventListener('pointerdown', outside)
    window.removeEventListener('keydown', menuEscape)
    if (restoreFocus) target?.focus()
  }
  function menuEscape(event) { if (event.key === 'Escape') { event.preventDefault(); closeMenu(true) } }
  function outside(event) { if (!event.target.closest('.agent-consultation-menu')) closeMenu() }
  function context(event, agent, group) {
    if (!agent.ready && !group) return
    event.preventDefault(); closeMenu()
    const rect = event.currentTarget.getBoundingClientRect()
    menu.value = { x: event.clientX || rect.right, y: event.clientY || rect.top, agent, groupId: group?.id, target: event.currentTarget,
      point: { x: event.screenX || window.screenX + rect.right, y: event.screenY || window.screenY + rect.top } }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', menuEscape)
    const current = menu.value
    void nextTick(() => { if (menu.value === current) document.querySelector('.agent-consultation-menu button')?.focus() })
  }
  function openMenuAgent() {
    if (!menu.value) return
    const request = { kind: menu.value.agent.kind, ...(menu.value.groupId ? { groupId: menu.value.groupId } : {}), point: menu.value.point }
    closeMenu(true); open(request)
  }
  onBeforeUnmount(() => { clearDrag(); closeMenu() })
  return { preview, setPreviewElement, menu, menuStyle, start, click, context, openMenuAgent, closeMenu }
}
