<template>
  <section ref="root" class="parallel-conversation" :class="{ 'parallel-single': visibleKinds.length === 1 }" :aria-label="t('conversation.parallel.title')" @keydown.esc="handleEscape">
    <div v-if="showAgentPicker || resizable" class="parallel-layout-toolbar">
    <nav v-if="showAgentPicker" class="parallel-agent-picker" :aria-label="t('conversation.parallel.visibleAgents')">
      <button v-for="kind in orderedKinds" :key="kind" type="button" :aria-pressed="String(visibleKinds.includes(kind))" @click="toggleKind(kind)">
        <img :src="agentLogo(kind, theme)" alt="" />{{ agentLabel(kind) }}
        <small v-if="laneStatus(kind)">{{ runStatusLabel(laneStatus(kind)) }}</small>
      </button>
      <button v-if="focusedKind" type="button" class="parallel-restore" @click="leaveFocus">{{ t('conversation.parallel.restore') }}</button>
    </nav>
    <button v-if="resizable" type="button" class="parallel-layout-reset" :aria-pressed="String(layout.mode.value === 'auto')" :title="t('conversation.parallel.resetLayout')" @click="layout.reset"><RefreshOutline />{{ t('conversation.parallel.autoLayout') }}</button>
    </div>
    <div v-if="kinds.length" ref="replies" :key="activeGroup.id" class="parallel-replies" :class="{ 'is-resizing': layout.dragging.value }" :data-count="visibleKinds.length" :style="layout.layoutStyle.value">
      <ConversationReplyLane v-for="(kind, orderIndex) in mountedKinds" v-show="visibleKinds.includes(kind)" :key="kind" :ref="element => setLane(kind, element)" :kind="kind" :style="lanePosition(kind)" :messages="laneMessages(kind)" :agent="laneAgent(kind)" :waiting="projection.lanes.get(kind).waiting" :current-message="projection.lanes.get(kind).currentMessage" :wait-reason="waitReason" :focusable="comparison && !narrow" :adjustable="resizable" :can-reorder="canReorderKinds" :order-index="orderIndex" :order-count="mountedKinds.length" :finalizer="kind === finalizerKind" :emphasized="layout.emphasizedKind.value === kind" :focused="focusedKind === kind" :inactive="!visibleKinds.includes(kind)" :controller="controller" @focus="focusKind(kind, $event)" @emphasize="layout.emphasize(kind)" @reading="layout.pauseReading" @reorder="moveKind" />
      <div v-if="resizable" class="parallel-resizer vertical" role="separator" tabindex="0" aria-orientation="vertical" :aria-label="t('conversation.parallel.resizeColumns')" :aria-valuenow="Math.round(layout.splits.value.x * 100)" aria-valuemin="0" aria-valuemax="100"
        @pointerdown="layout.startDrag('x', $event)" @pointermove="layout.moveDrag" @pointerup="layout.finishDrag" @pointercancel="layout.cancelDrag" @lostpointercapture="layout.cancelDrag" @keydown="layout.resizeByKey('x', $event)" @dblclick="layout.reset" />
      <div v-if="resizable && mountedKinds.length > 2" class="parallel-resizer horizontal" role="separator" tabindex="0" aria-orientation="horizontal" :aria-label="t('conversation.parallel.resizeRows')" :aria-valuenow="Math.round(layout.splits.value.y * 100)" aria-valuemin="0" aria-valuemax="100"
        @pointerdown="layout.startDrag('y', $event)" @pointermove="layout.moveDrag" @pointerup="layout.finishDrag" @pointercancel="layout.cancelDrag" @lostpointercapture="layout.cancelDrag" @keydown="layout.resizeByKey('y', $event)" @dblclick="layout.reset" />
    </div>
    <div v-if="preparing || notices.length" class="parallel-feedback">
    <ConversationActivityIndicator v-if="preparing" preparing class="conversation-preparing" />
    <details v-if="notices.length" class="parallel-notices">
      <summary>{{ t('conversation.parallel.notices', { count: notices.length }) }}</summary>
      <ConversationMessageList :messages="notices" :controller="controller" />
    </details>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RefreshOutline } from '@vicons/ionicons5'
import { agentLabel, agentLogo } from '../catalog.js'
import ConversationActivityIndicator from './ConversationActivityIndicator.vue'
import { orderAgentKinds, readGroupAgentOrder, saveGroupAgentOrder } from '../agentOrder.js'
import { continuousConversationLanes } from '../parallelConversationModel.js'
import { replySpacePriority } from '../parallelReplyLayout.js'
import { useParallelReplyLayout } from '../composables/useParallelReplyLayout.js'
import ConversationMessageList from './ConversationMessageList.vue'
import ConversationReplyLane from './ConversationReplyLane.vue'

const props = defineProps({ controller: { type: Object, required: true }, comparison: Boolean, preparing: Boolean })
const { activeGroup, activeRun, parallelMessages, t, theme, runStatusLabel, messageTraceStatus, traceSourceRequest } = props.controller
const projection = computed(() => continuousConversationLanes(parallelMessages.value, activeGroup.value, activeRun.value))
const kinds = computed(() => projection.value.kinds)
const agentOrder = ref([])
const orderedKinds = computed(() => orderAgentKinds(kinds.value, agentOrder.value))
const finalizerKind = computed(() => {
  const run = activeRun.value
  if (run?.mode !== 'auto' || (run.orchestration?.discussionStyle || 'sequential') !== 'sequential') return ''
  const targets = Array.isArray(run.targetKinds) ? run.targetKinds : []
  const failed = new Set(Array.isArray(run.failedKinds) ? run.failedKinds : [])
  return targets.filter(kind => !failed.has(kind)).at(-1) || targets.at(-1) || ''
})
const laneRefs = new Map()
function setLane(kind, element) { if (element) laneRefs.set(kind, element); else laneRefs.delete(kind) }
const selectedKinds = ref([])
const agentSelectionChanged = ref(false)
const focusedKind = ref('')
const activeKind = ref('')
const visitedKinds = ref([])
const root = ref(null)
const replies = ref(null)
const narrow = ref(false)
let resizeObserver
let focusTrigger
const showAgentPicker = computed(() => (!props.comparison && kinds.value.length > 1) || narrow.value || kinds.value.length > 4 || agentSelectionChanged.value)
const mountedKinds = computed(() => {
  const selected = orderedKinds.value.filter(kind => selectedKinds.value.includes(kind))
  if (!props.comparison) return visitedKinds.value.filter(kind => kinds.value.includes(kind))
  return narrow.value ? [focusedKind.value && selected.includes(focusedKind.value) ? focusedKind.value : selected[0]].filter(Boolean) : selected.slice(0, 4)
})
const visibleKinds = computed(() => !props.comparison ? [activeKind.value] : focusedKind.value ? [focusedKind.value] : mountedKinds.value)
const waitReason = computed(() => activeRun.value?.mode === 'auto'
  && (activeRun.value?.orchestration?.discussionStyle || 'sequential') === 'sequential'
  ? t('conversation.parallel.waitingTurn') : t('conversation.parallel.waitingStart'))
const notices = computed(() => projection.value.notices)
const laneMessages = kind => projection.value.lanes.get(kind)?.messages || []
const laneAgent = kind => projection.value.lanes.get(kind)?.agent || null
const laneStatus = kind => {
  const lane = projection.value.lanes.get(kind)
  const message = lane?.waiting ? lane.currentMessage : lane?.messages.findLast(message => message.agentKind === kind)
  return lane?.agent?.status || (message ? messageTraceStatus(message) : lane?.waiting ? 'queued' : '')
}
const resizable = computed(() => props.comparison && !narrow.value && !focusedKind.value && mountedKinds.value.length > 1)
const canReorderKinds = computed(() => props.comparison && !narrow.value && !focusedKind.value && mountedKinds.value.length > 1)
const layoutEntries = computed(() => mountedKinds.value.map(kind => {
  const lane = projection.value.lanes.get(kind)
  return { kind, priority: replySpacePriority(lane.waiting ? [lane.currentMessage].filter(Boolean) : lane.messages.slice(-1), lane.agent) }
}))
const layout = useParallelReplyLayout({ entries: layoutEntries, enabled: resizable, viewport: replies,
  contextKey: computed(() => `${activeGroup.value.id}:${[...mountedKinds.value].sort().join(',')}`) })
function lanePosition(kind) {
  if (!resizable.value) return {}
  const index = mountedKinds.value.indexOf(kind)
  return { gridRow: index < 2 ? '1' : '2', gridColumn: mountedKinds.value.length === 3 && index === 2 ? '1 / -1' : String(index % 2 + 1) }
}
function handleEscape() {
  if (layout.dragging.value) layout.cancelDrag()
  else if (focusedKind.value) void leaveFocus()
  else if (layout.mode.value !== 'auto') layout.reset()
}
function moveKind(kind, direction) {
  const visibleOrder = mountedKinds.value
  const index = visibleOrder.indexOf(kind)
  const neighbor = visibleOrder[index + direction]
  if (!neighbor) return
  const nextOrder = [...orderedKinds.value]
  const fromIndex = nextOrder.indexOf(kind)
  nextOrder.splice(fromIndex, 1)
  const neighborIndex = nextOrder.indexOf(neighbor)
  nextOrder.splice(neighborIndex + (direction > 0 ? 1 : 0), 0, kind)
  agentOrder.value = saveGroupAgentOrder(activeGroup.value?.id, nextOrder)
}
function toggleKind(kind) {
  if (!props.comparison) {
    activeKind.value = kind
    if (!visitedKinds.value.includes(kind)) visitedKinds.value = [...visitedKinds.value.slice(-3), kind]
    return
  }
  agentSelectionChanged.value = true
  if (narrow.value) { selectedKinds.value = [kind]; focusedKind.value = ''; return }
  const kinds = selectedKinds.value
  if (kinds.includes(kind)) {
    if (kinds.length > 1) selectedKinds.value = kinds.filter(item => item !== kind)
  } else selectedKinds.value = [...kinds.slice(-(4 - 1)), kind]
  if (!selectedKinds.value.includes(focusedKind.value)) focusedKind.value = ''
}
async function focusKind(kind, trigger) {
  if (focusedKind.value === kind) { leaveFocus(); return }
  focusTrigger = { kind, trigger }
  focusedKind.value = kind
  await nextTick()
  root.value?.querySelector('.reply-lane[data-focused="true"] .reply-lane-header > .icon-button')?.focus()
}
async function leaveFocus() {
  if (!focusedKind.value) return
  focusedKind.value = ''
  await nextTick()
  focusTrigger?.trigger?.focus()
}
watch(() => activeGroup.value?.id, groupId => {
  agentOrder.value = readGroupAgentOrder(groupId)
  focusedKind.value = ''
  agentSelectionChanged.value = false
  selectedKinds.value = orderedKinds.value.slice(0, 4)
  if (!orderedKinds.value.includes(activeKind.value)) activeKind.value = orderedKinds.value[0] || ''
  visitedKinds.value = [activeKind.value].filter(Boolean)
}, { immediate: true })
watch(() => props.comparison, () => { focusedKind.value = '' })
watch(() => kinds.value.join('\u0000'), () => {
  const retained = selectedKinds.value.filter(kind => kinds.value.includes(kind))
  selectedKinds.value = retained.length && agentSelectionChanged.value ? retained : orderedKinds.value.slice(0, 4)
  if (!orderedKinds.value.includes(activeKind.value)) activeKind.value = orderedKinds.value[0] || ''
  visitedKinds.value = [...new Set([...visitedKinds.value.filter(kind => kinds.value.includes(kind)), activeKind.value])].filter(Boolean).slice(-4)
}, { immediate: true })
watch(() => mountedKinds.value.join('\u0000'), () => {
  if (layout.mode.value === 'emphasis' && layout.emphasizedKind.value) layout.emphasize(layout.emphasizedKind.value)
}, { flush: 'post' })
watch(traceSourceRequest, async request => {
  if (!request) return
  const message = parallelMessages.value.find(message => message.id === request.messageId)
  const kind = message?.agentKind || kinds.value.find(kind => laneMessages(kind).some(message => message.id === request.messageId))
  if (kind) {
    activeKind.value = kind
    if (!visitedKinds.value.includes(kind)) visitedKinds.value = [...visitedKinds.value.slice(-3), kind]
    if (narrow.value) selectedKinds.value = [kind]
    else if (!selectedKinds.value.includes(kind)) {
      selectedKinds.value = [...selectedKinds.value.slice(-3), kind]
      agentSelectionChanged.value = true
    }
    focusedKind.value = ''
    await nextTick()
    laneRefs.get(kind)?.revealMessage(request.messageId)
  }
}, { flush: 'sync' })
onMounted(() => {
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(entries => {
      const rootEntry = entries.find(entry => entry.target === root.value) || entries.find(entry => !entry.target)
      if (rootEntry) narrow.value = rootEntry.contentRect.width < 760
      layout.resized()
    })
    resizeObserver.observe(root.value)
    if (replies.value) resizeObserver.observe(replies.value)
  }
  layout.resized()
})
watch(replies, (element, previous) => {
  if (previous) resizeObserver?.unobserve(previous)
  if (element) { resizeObserver?.observe(element); layout.resized() }
}, { flush: 'post' })
onBeforeUnmount(() => resizeObserver?.disconnect())
</script>
