<template>
  <nav v-if="items.length" ref="rail" class="turn-rail message-position-rail" :aria-label="t('conversation.turnRail')" :style="{ '--rail-count': items.length }">
    <button v-for="item in items" :key="item.id" type="button" :class="{ active: currentId === item.id }"
      :data-status="item.status" :aria-current="currentId === item.id ? 'true' : undefined"
      :aria-label="item.label" :title="item.label" @click="jump(item)">
      <span aria-hidden="true" />
      <span class="turn-rail-tooltip" aria-hidden="true">{{ item.label }}</span>
    </button>
  </nav>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n.js'

const props = defineProps({
  items: { type: Array, required: true },
  scroller: { type: Object, default: null },
  activeId: { type: String, default: '' },
  navigate: { type: Function, default: null },
})
const visibleId = ref('')
const rail = ref(null)
const currentId = computed(() => visibleId.value || props.activeId || props.items.at(-1)?.id)
let observer
let mutationObserver
let frame = null
let disposed = false
let targetElements = []
let targetsById = new Map()
function targets() {
  return targetElements
}
function refreshTargets() {
  const ids = new Set(props.items.map(item => item.id))
  targetsById = new Map([...(props.scroller?.querySelectorAll('[data-message-id]') || [])]
    .filter(element => ids.has(element.dataset.messageId))
    .map(element => [element.dataset.messageId, element]))
  targetElements = [...targetsById.values()]
}
function updatePosition() {
  if (!props.scroller?.clientHeight) return
  if (props.scroller.scrollHeight > props.scroller.clientHeight
      && props.scroller.scrollHeight - props.scroller.scrollTop - props.scroller.clientHeight <= 2) {
    visibleId.value = props.items.at(-1)?.id || ''
    return
  }
  const boundary = props.scroller.getBoundingClientRect().top + 36
  const elements = targets()
  let low = 0
  let high = elements.length - 1
  let selected = elements[0]
  while (low <= high) {
    const middle = (low + high) >> 1
    const element = elements[middle]
    if (element.getBoundingClientRect().top <= boundary) {
      selected = element
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  visibleId.value = selected?.dataset.messageId || ''
}
function scheduleUpdate() {
  if (frame !== null || !props.items.length) return
  frame = requestAnimationFrame(() => { frame = null; updatePosition() })
}
async function jump(item) {
  await props.navigate?.(item.id)
  await nextTick()
  if (disposed) return
  const target = targetsById.get(item.id)
  if (!target || !props.scroller) return
  const top = target.getBoundingClientRect().top - props.scroller.getBoundingClientRect().top + props.scroller.scrollTop - 20
  // Immediate positioning also respects reduced-motion preferences.
  props.scroller.scrollTo?.({ top: Math.max(0, top), behavior: 'instant' })
  props.scroller.dispatchEvent(new Event('scroll'))
  visibleId.value = item.id
}
watch(() => props.scroller, (element, previous) => {
  previous?.removeEventListener('scroll', scheduleUpdate)
  observer?.disconnect()
  mutationObserver?.disconnect()
  visibleId.value = ''
  targetElements = []
  targetsById = new Map()
  if (!element) return
  element.addEventListener('scroll', scheduleUpdate, { passive: true })
  refreshTargets()
  if (typeof MutationObserver === 'function') {
    mutationObserver = new MutationObserver(() => {
      refreshTargets()
      scheduleUpdate()
    })
    mutationObserver.observe(element, { childList: true })
  }
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(scheduleUpdate)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
  }
  scheduleUpdate()
}, { immediate: true, flush: 'post' })
watch(() => props.items, () => {
  refreshTargets()
  if (!props.items.some(item => item.id === visibleId.value)) visibleId.value = ''
  scheduleUpdate()
}, { flush: 'post' })
watch(currentId, async () => {
  await nextTick()
  const button = rail.value?.querySelector('[aria-current="true"]')
  if (button && rail.value.clientHeight) {
    rail.value.scrollTop = Math.max(0, button.offsetTop - rail.value.clientHeight / 2)
  }
})
onBeforeUnmount(() => {
  disposed = true
  props.scroller?.removeEventListener('scroll', scheduleUpdate)
  observer?.disconnect()
  mutationObserver?.disconnect()
  if (frame !== null) cancelAnimationFrame(frame)
})
</script>

<style scoped>
.message-position-rail {
  position: absolute; left: 3px; top: 50%; width: 24px; padding: 0;
  height: min(calc(var(--rail-count) * 14px), calc(100% - 80px));
  max-height: calc(100% - 80px); overflow-y: auto; scrollbar-width: none;
  transform: translateY(-50%); gap: 0; z-index: 4;
}
.message-position-rail::-webkit-scrollbar { display: none; }
.message-position-rail button { flex: 1 0 6px; width: 24px; min-height: 6px; max-height: 16px; }
.message-position-rail button > span:first-child { --turn-width: 9px; --turn-height: 2px; background: var(--faint); opacity: .4; border-radius: 0; }
.message-position-rail button.active > span:first-child { background: var(--text); opacity: .95; }
.message-position-rail button:hover > span:first-child, .message-position-rail button:focus-visible > span:first-child { opacity: 1; }
.message-position-rail button:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
</style>
