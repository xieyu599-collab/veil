<template>
  <button ref="trigger" v-bind="$attrs" class="quiet-select" :class="{ 'is-open': open }" type="button"
    :disabled="disabled" :aria-label="label || $attrs['aria-label']" aria-haspopup="listbox"
    :aria-expanded="open" :aria-controls="open ? menuId : undefined" :data-value="String(modelValue)"
    @click="open ? close() : show()" @keydown="triggerKeydown">
    <span>{{ displayLabel || selected?.label || placeholder }}</span><ChevronDownOutline aria-hidden="true" />
  </button>
  <Teleport to="body">
    <Transition name="quiet-menu">
      <div v-if="open" :id="menuId" ref="menu" class="quiet-select-menu" role="listbox" tabindex="-1"
        :aria-label="label || $attrs['aria-label']" :aria-activedescendant="activeIndex >= 0 ? `${menuId}-${activeIndex}` : undefined"
        :style="menuStyle" @keydown="menuKeydown" @focusout="focusOutside">
        <button v-for="(option, index) in options" :id="`${menuId}-${index}`" :key="String(option.value)" type="button"
          role="option" tabindex="-1" :aria-selected="option.value === modelValue" :aria-disabled="Boolean(option.disabled)"
          :class="{ 'is-active': index === activeIndex }" :data-value="String(option.value)"
          @pointermove="!option.disabled && (activeIndex = index)" @mousedown.prevent @click="choose(index)">
          <span><strong>{{ option.label }}</strong><small v-if="option.description">{{ option.description }}</small></span>
          <CheckmarkOutline v-if="option.value === modelValue" aria-hidden="true" />
        </button>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { CheckmarkOutline, ChevronDownOutline } from '@vicons/ionicons5'

defineOptions({ inheritAttrs: false })
const props = defineProps({
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] },
  label: { type: String, default: '' },
  displayLabel: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue', 'change'])
const trigger = ref(null)
const menu = ref(null)
const open = ref(false)
const activeIndex = ref(-1)
const menuStyle = ref({ visibility: 'hidden' })
const menuId = `quiet-select-${useId()}`
const selected = computed(() => props.options.find(option => option.value === props.modelValue))
let search = ''
let searchTimer
let observer
let positionedFrame

function position() {
  if (!open.value || !trigger.value || !menu.value) return
  const anchor = trigger.value.getBoundingClientRect()
  const popup = menu.value.getBoundingClientRect()
  const availableBelow = innerHeight - anchor.bottom - 16
  const above = availableBelow < Math.min(popup.height, 180) && anchor.top > availableBelow
  const maxHeight = Math.max(80, Math.min(320, above ? anchor.top - 16 : availableBelow))
  const width = Math.min(360, Math.max(Math.min(anchor.width, 320), 180), innerWidth - 24)
  const height = Math.min(popup.height, maxHeight)
  menuStyle.value = {
    width: `${width}px`, maxHeight: `${maxHeight}px`,
    left: `${Math.max(12, Math.min(anchor.left, innerWidth - width - 12))}px`,
    top: `${above ? Math.max(12, anchor.top - height - 6) : anchor.bottom + 6}px`,
    '--quiet-menu-origin': above ? 'bottom left' : 'top left',
  }
}
function schedulePosition() {
  if (!open.value || positionedFrame != null) return
  positionedFrame = requestAnimationFrame(() => { positionedFrame = null; position() })
}
async function show(direction = 1) {
  if (props.disabled || trigger.value?.matches(':disabled') || !props.options.some(option => !option.disabled)) return
  const selectedIndex = props.options.findIndex(option => option.value === props.modelValue && !option.disabled)
  activeIndex.value = selectedIndex >= 0 ? selectedIndex : direction > 0
    ? props.options.findIndex(option => !option.disabled)
    : props.options.findLastIndex(option => !option.disabled)
  open.value = true
  menuStyle.value = { visibility: 'hidden' }
  await nextTick()
  if (!open.value || !trigger.value || !menu.value) return
  position()
  // Apply the visible position before focusing; Chromium ignores focus on
  // the initially hidden menu, even though the element is already mounted.
  await nextTick()
  if (!open.value || !trigger.value || !menu.value) return
  menu.value?.focus({ preventScroll: true })
  scrollActive()
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(schedulePosition)
    observer.observe(trigger.value)
    observer.observe(menu.value)
  }
}
function close(restoreFocus = true) {
  if (!open.value) return
  open.value = false
  observer?.disconnect()
  observer = null
  if (positionedFrame != null) cancelAnimationFrame(positionedFrame)
  positionedFrame = null
  clearTimeout(searchTimer)
  search = ''
  if (restoreFocus) trigger.value?.focus({ preventScroll: true })
}
function choose(index) {
  const option = props.options[index]
  if (!option || option.disabled || props.disabled) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
  close()
}
function scrollActive() { menu.value?.querySelector(`[id="${menuId}-${activeIndex.value}"]`)?.scrollIntoView?.({ block: 'nearest' }) }
function move(direction, edge) {
  const indices = props.options.flatMap((option, index) => option.disabled ? [] : [index])
  if (!indices.length) return
  const current = indices.indexOf(activeIndex.value)
  activeIndex.value = edge === 'start' ? indices[0] : edge === 'end' ? indices.at(-1)
    : indices[(current + direction + indices.length) % indices.length]
  scrollActive()
}
function triggerKeydown(event) {
  if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
    event.preventDefault()
    if (!open.value) void show(event.key === 'ArrowUp' ? -1 : 1)
  }
}
function menuKeydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
  else if (event.key === 'Tab') { close() }
  else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    move(event.key === 'ArrowUp' ? -1 : 1, event.key === 'Home' ? 'start' : event.key === 'End' ? 'end' : '')
  } else if (['Enter', ' '].includes(event.key)) { event.preventDefault(); choose(activeIndex.value) }
  else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    search += event.key.toLocaleLowerCase()
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { search = '' }, 600)
    const index = props.options.findIndex(option => !option.disabled && option.label.toLocaleLowerCase().startsWith(search))
    if (index >= 0) { activeIndex.value = index; scrollActive() }
  }
}
function outside(event) {
  if (!trigger.value?.contains(event.target) && !menu.value?.contains(event.target)) close(false)
}
function scrolled(event) { if (!(event.target instanceof Node) || !menu.value?.contains(event.target)) close(false) }
function focusOutside(event) { if (event.relatedTarget && !menu.value?.contains(event.relatedTarget)) close(false) }
function back() { close() }
watch(() => props.disabled, value => { if (value) close(false) })
watch(() => props.options, () => {
  if (!open.value) return
  if (!props.options.some(option => !option.disabled)) { close(); return }
  if (!props.options[activeIndex.value] || props.options[activeIndex.value].disabled) move(1, 'start')
  void nextTick(schedulePosition)
})
function listen(enabled) {
  const method = enabled ? 'addEventListener' : 'removeEventListener'
  document[method]('pointerdown', outside)
  window[method]('resize', schedulePosition)
  window[method]('scroll', scrolled, true)
  window[method]('popstate', back)
}
watch(open, listen, { flush: 'sync' })
onBeforeUnmount(() => { close(false); listen(false) })
</script>

<style>
.quiet-select {
  display: inline-flex; align-items: center; justify-content: space-between; gap: 8px;
  min-width: 0; max-width: 100%; min-height: 30px; padding: 5px 10px;
  border: 0; border-radius: 10px; background: transparent; color: var(--text-soft);
  font: inherit; font-size: 12px; text-align: left; cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.quiet-select > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.quiet-select > svg { width: 13px; height: 13px; flex: 0 0 auto; color: var(--muted); }
.quiet-select:hover, .quiet-select.is-open { background: var(--surface-hover); color: var(--text); }
.quiet-select:disabled { opacity: .45; cursor: default; }
.quiet-select:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.quiet-select-menu {
  position: fixed; z-index: 500; overflow: auto; overscroll-behavior: contain;
  box-sizing: border-box; padding: 5px; border: 1px solid var(--border); border-radius: 14px;
  background: var(--surface-raised); color: var(--text); box-shadow: 0 8px 28px rgb(0 0 0 / .16);
  outline: none; transform-origin: var(--quiet-menu-origin, top left);
}
.quiet-select-menu > button {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  width: 100%; min-height: 34px; padding: 7px 10px; border: 0; border-radius: 9px;
  background: transparent; color: var(--text-soft); font: inherit; font-size: 12px; text-align: left; cursor: pointer;
}
.quiet-select-menu > button.is-active { background: var(--surface-hover); color: var(--text); }
.quiet-select-menu > button[aria-disabled="true"] { opacity: .4; cursor: default; }
.quiet-select-menu > button > span { display: grid; gap: 3px; min-width: 0; }
.quiet-select-menu strong { font-size: 12px; font-weight: 400; overflow-wrap: anywhere; }
.quiet-select-menu small { color: var(--muted); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.quiet-select-menu svg { width: 14px; height: 14px; flex: 0 0 auto; color: var(--text-soft); }
.quiet-menu-enter-active, .quiet-menu-leave-active { transition: opacity 100ms ease, transform 100ms ease; }
.quiet-menu-enter-from, .quiet-menu-leave-to { opacity: 0; transform: translateY(-3px); }
@media (prefers-reduced-motion: reduce) {
  .quiet-select, .quiet-menu-enter-active, .quiet-menu-leave-active { transition: none; }
}
</style>
