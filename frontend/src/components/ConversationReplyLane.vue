<template>
  <section class="reply-lane" :aria-label="agentLabel(kind)" :data-kind="kind" :data-focused="focused" :data-emphasized="emphasized" @wheel.passive="handleWheel" @touchstart.passive="handleReadingIntent" @keydown="handleReadingKey">
    <header class="reply-lane-header">
      <img :src="agentLogo(kind, theme)" alt="" />
      <component :is="adjustable ? 'button' : 'div'" class="reply-lane-identity" :type="adjustable ? 'button' : undefined" :aria-pressed="adjustable ? String(emphasized) : undefined" :title="adjustable ? t('conversation.parallel.enlarge', { agent: agentLabel(kind) }) : undefined" @click="adjustable && $emit('emphasize')">
        <strong>{{ agentLabel(kind) }}</strong>
        <small v-if="finalizer" class="reply-lane-finalizer">{{ t('conversation.parallel.finalizer') }}</small>
        <small v-if="model" :title="model">{{ model }}</small>
      </component>
      <span class="reply-lane-status" :data-status="status">{{ statusLabel }}</span>
      <div v-if="canReorder" class="reply-lane-order">
        <button type="button" :disabled="orderIndex <= 0" :aria-label="t('conversation.parallel.moveEarlier', { agent: agentLabel(kind) })" :title="t('conversation.parallel.moveEarlier', { agent: agentLabel(kind) })" @click.stop="$emit('reorder', kind, -1)"><ChevronBackOutline /></button>
        <button type="button" :disabled="orderIndex >= orderCount - 1" :aria-label="t('conversation.parallel.moveLater', { agent: agentLabel(kind) })" :title="t('conversation.parallel.moveLater', { agent: agentLabel(kind) })" @click.stop="$emit('reorder', kind, 1)"><ChevronForwardOutline /></button>
      </div>
      <button v-if="focusable" type="button" class="icon-button" :aria-label="t(focused ? 'conversation.parallel.restore' : 'conversation.parallel.focus', { agent: agentLabel(kind) })" @click="$emit('focus', $event.currentTarget)">
        <ContractOutline v-if="focused" /><ExpandOutline v-else />
      </button>
    </header>
    <div ref="scroller" class="reply-lane-scroll" tabindex="0" :aria-label="t('conversation.parallel.replyRegion', { agent: agentLabel(kind) })" @scroll.passive="handleScroll" @pointerdown="handleReadingIntent">
      <ConversationMessageList :messages="messages" :user-id-prefix="kind" :controller="controller" />
      <p v-if="!lastMessage || (waiting && !currentMessage)" class="reply-lane-empty" role="status">{{ waiting && !agent ? waitReason : statusLabel }}</p>
    </div>
    <ConversationMessageRail :items="railItems" :scroller="scroller" :navigate="navigateFromRail" />
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronBackOutline, ChevronForwardOutline, ContractOutline, ExpandOutline } from '@vicons/ionicons5'
import { agentLabel, agentLogo } from '../catalog.js'
import { replyModelLabel } from '../parallelConversationModel.js'
import { messageWorkstreamEvents } from '../conversationTimelineModel.js'
import ConversationMessageList from './ConversationMessageList.vue'
import ConversationMessageRail from './ConversationMessageRail.vue'

const props = defineProps({
  kind: { type: String, required: true },
  messages: { type: Array, required: true },
  agent: { type: Object, default: null },
  waiting: Boolean,
  currentMessage: { type: Object, default: null },
  waitReason: { type: String, default: '' },
  focusable: { type: Boolean, default: true },
  focused: Boolean,
  adjustable: Boolean,
  canReorder: Boolean,
  finalizer: Boolean,
  orderIndex: { type: Number, default: 0 },
  orderCount: { type: Number, default: 1 },
  emphasized: Boolean,
  inactive: Boolean,
  controller: { type: Object, required: true },
})
const emit = defineEmits(['focus', 'emphasize', 'reading', 'reorder'])
const { t, theme, messageTraceKey, messageTraceStatus, runStatusLabel } = props.controller
const scroller = ref(null)
const railItems = computed(() => props.messages.filter(message => message.role === 'user')
  .map(message => ({ id: message.id, label: String(message.content || '').trim().slice(0, 100) || t('conversation.attachmentTurn') })))
let readingHistory = false
function navigateFromRail() {
  readingHistory = true
  if (frame !== null) { cancelAnimationFrame(frame); frame = null }
  emit('reading')
}
const lastMessage = computed(() => props.messages.findLast(message => message.agentKind === props.kind))
const status = computed(() => {
  const message = props.waiting ? props.currentMessage : lastMessage.value
  return props.agent?.status || (message ? messageTraceStatus(message) : '') || (props.waiting ? 'queued' : '')
})
const statusLabel = computed(() => status.value ? runStatusLabel(status.value) : t('conversation.parallel.noReply'))
const model = computed(() => replyModelLabel(lastMessage.value))
let frame = null
let lastScrollTop = 0
function handleReadingIntent() { lastScrollTop = scroller.value?.scrollTop || 0; navigateFromRail() }
function handleWheel(event) { emit('reading'); if (event.deltaY < 0) handleReadingIntent() }
function handleReadingKey(event) {
  if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
    if (scroller.value?.contains(event.target) && (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || event.key === ' ' && event.shiftKey)) handleReadingIntent()
  }
}
function handleScroll() {
  if (props.inactive) return
  const element = scroller.value
  if (!element) return
  const movingDown = element.scrollTop > lastScrollTop
  if (element.scrollTop < lastScrollTop) navigateFromRail()
  if (readingHistory && movingDown && element.scrollHeight - element.clientHeight - element.scrollTop <= 2) readingHistory = false
  lastScrollTop = element.scrollTop
}
function scheduleFollow() {
  if (frame !== null || props.inactive || readingHistory) return
  frame = requestAnimationFrame(() => {
    frame = null
    if (!props.inactive && !readingHistory && scroller.value) {
      scroller.value.scrollTop = scroller.value.scrollHeight
      lastScrollTop = scroller.value.scrollTop
    }
  })
}
function revealMessage(id) {
  const element = [...(scroller.value?.querySelectorAll('[data-message-id]') || [])].find(element => element.dataset.messageId === id)
  if (!element) return
  handleReadingIntent()
  element.scrollIntoView?.({ block: 'nearest', behavior: 'auto' })
  element.setAttribute('tabindex', '-1')
  element.focus({ preventScroll: true })
  element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true })
}
watch(() => props.messages.map(message => `${message.id}:${message.content?.length || 0}:${messageTraceKey(message)}:${messageWorkstreamEvents(message).map(event => `${event.seq}:${event.status}:${event.summary?.length || 0}`).join(',')}`).join('\u0000'), scheduleFollow, { flush: 'post' })
watch(() => props.inactive, async inactive => {
  if (inactive) return
  await nextTick()
  if (!props.inactive) scheduleFollow()
}, { flush: 'sync' })
// A height change while focusing must not reset a reader's scroll position.
onMounted(async () => {
  await nextTick()
  if (props.waiting || props.messages.some(message => message.provisional)) scheduleFollow()
  else handleScroll()
})
onBeforeUnmount(() => { if (frame !== null) cancelAnimationFrame(frame) })
defineExpose({ scroller, revealMessage })
</script>
