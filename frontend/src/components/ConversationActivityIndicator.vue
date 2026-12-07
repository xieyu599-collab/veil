<template>
  <p v-if="phase" class="conversation-activity" :data-phase="phase" :data-busy="busy" role="status" aria-live="polite" :aria-label="label">
    <span class="conversation-activity-dot" aria-hidden="true" />
    <span>{{ label }}</span>
    <time v-if="elapsed >= 15" class="conversation-activity-elapsed">{{ t('responseStatus.elapsed', { seconds: elapsed }) }}</time>
    <span v-if="silent" class="conversation-activity-silence">{{ t('responseStatus.silent', { seconds: silentSeconds }) }}</span>
    <button v-if="canStop" class="conversation-activity-stop" type="button" :disabled="stopping"
      :aria-label="t(stopping ? 'responseStatus.stopping' : 'responseStatus.stop')"
      :title="t(stopping ? 'responseStatus.stopping' : 'responseStatus.stop')" @click.stop="$emit('stop')">
      <StopCircleOutline aria-hidden="true" />
    </button>
  </p>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { StopCircleOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'
import { messageTraceEvents, messageTraceStatus, workstreamAnswer } from '../conversationTimelineModel.js'
import { actionDescription, isRunningAction, isToolEvent, logicalWorkEvents, retryActivity, workstreamPreview } from '../workstreamPresentation.js'
import { timestampValue } from '../conversationOrdering.js'

const props = defineProps({
  message: { type: Object, default: null },
  preparing: Boolean,
  waitingForInput: Boolean,
  canStop: Boolean,
  stopping: Boolean,
})
defineEmits(['stop'])
const liveStatuses = new Set(['queued', 'pending', 'running', 'in_progress', 'preparing', 'streaming', 'waiting'])
const status = computed(() => messageTraceStatus(props.message))
const events = computed(() => logicalWorkEvents(messageTraceEvents(props.message)))
const latestProgress = computed(() => {
  let latest
  for (const event of messageTraceEvents(props.message)) {
    if (event.id === 'silence' || event.title === 'waiting_for_output') continue
    const progress = ['answer_delta', 'commentary', 'reasoning_summary', 'plan', 'tool_start', 'tool_update', 'tool_result_summary', 'warning'].includes(event.type)
      || (event.type === 'status' && event.id === 'native-lifecycle')
    if (progress && (!latest || Number(event.seq || 0) >= Number(latest.seq || 0))) latest = event
  }
  return latest
})
const nativePhase = computed(() => events.value.findLast(event => event.id === 'native-lifecycle')?.title)
const outputResumed = ref(false)
watch(() => props.message?.content, () => { outputResumed.value = true }, { flush: 'sync' })
watch([() => props.message?.id, () => latestProgress.value?.seq, () => latestProgress.value?.timestamp,
  () => latestProgress.value?.type, () => latestProgress.value?.status],
() => { outputResumed.value = false }, { flush: 'sync' })
const tool = computed(() => {
  // Logical events already merge updates by tool-call ID. Pair legacy events
  // without IDs only when their full title/summary match, preserving retries.
  const pending = []
  for (const event of events.value) {
    if (!isToolEvent(event)) continue
    if (isRunningAction(event)) pending.push(event)
    else if (!event.id) {
      const index = pending.findIndex(previous => !previous.id && previous.title === event.title && previous.summary === event.summary)
      if (index >= 0) pending.splice(index, 1)
    }
  }
  return pending.at(-1)
})
const phase = computed(() => {
  if (props.preparing) return 'preparing'
  if (!liveStatuses.has(status.value) && !(props.message?.provisional && !status.value)) return ''
  if (props.stopping) return 'stopping'
  if (props.waitingForInput) return 'waitingForInput'
  if (['queued', 'pending'].includes(status.value)) return 'queued'
  if (status.value === 'preparing') return 'preparing'
  if (nativePhase.value === 'agent_result_received') return 'finishing'
  if (retryActivity(events.value, status.value)) return 'reconnecting'
  if (workstreamPreview(events.value, status.value).some(event => event.type === 'warning')) return 'needsAttention'
  if (tool.value) return 'tool'
  // A tool result after a paragraph means the Agent is working on its next
  // step. Existing answer text alone does not prove it is still streaming.
  if (latestProgress.value?.type === 'tool_result_summary' && !outputResumed.value
      && !(timestampValue(props.message?.liveAgentRun?.lastActivityAt) > timestampValue(latestProgress.value.timestamp))) return 'thinking'
  if (!workstreamAnswer(props.message) && props.message?.agentKind === 'workbuddy'
      && !latestProgress.value) return 'waitingForAgent'
  if (!workstreamAnswer(props.message) && nativePhase.value === 'agent_ready'
      && latestProgress.value?.id === 'native-lifecycle') return 'waitingForReply'
  return workstreamAnswer(props.message) ? 'replying' : 'thinking'
})
const busy = computed(() => !['queued', 'waitingForInput', 'needsAttention'].includes(phase.value))
const now = ref(Date.now())
const observedAt = Date.now()
const observedProgress = timestampValue(latestProgress.value?.timestamp)
  || timestampValue(props.message?.liveAgentRun?.lastActivityAt)
  || timestampValue(props.message?.liveAgentRun?.startedAt)
const lastProgressAt = ref(observedProgress && observedAt - observedProgress >= 0
  && observedAt - observedProgress <= 24 * 60 * 60 * 1000 ? observedProgress : observedAt)
watch([() => props.message?.id, () => props.message?.content, () => latestProgress.value?.seq,
  () => latestProgress.value?.type, () => latestProgress.value?.status, () => latestProgress.value?.summary, () => latestProgress.value?.detail],
() => { lastProgressAt.value = Date.now() })
const started = computed(() => {
  const value = timestampValue(props.message?.liveAgentRun?.startedAt || props.message?.trace?.startedAt || props.message?.createdAt)
  // Restored or malformed stale snapshots must not display years of elapsed time.
  return value && Math.abs(observedAt - value) <= 24 * 60 * 60 * 1000 ? value : observedAt
})
const elapsed = computed(() => started.value ? Math.max(0, Math.floor((now.value - started.value) / 1000)) : 0)
const silentSeconds = computed(() => Math.max(0, Math.floor((now.value - lastProgressAt.value) / 1000)))
const silent = computed(() => Boolean(phase.value) && !['queued', 'preparing', 'waitingForInput', 'needsAttention', 'stopping'].includes(phase.value)
  && silentSeconds.value >= 30)
let timer
watch([phase, started], () => {
  clearInterval(timer); now.value = Date.now()
  if (phase.value && started.value) timer = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })
onBeforeUnmount(() => clearInterval(timer))
const label = computed(() => {
  if (phase.value === 'tool') {
    const { kind } = actionDescription(tool.value)
    return t(`responseStatus.tool.${kind}`)
  }
  return phase.value ? t(`responseStatus.${phase.value}`) : ''
})
</script>

<style scoped>
.conversation-activity { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; min-width: 0; margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.conversation-activity-dot { width: 5px; height: 5px; flex: 0 0 5px; border-radius: 50%; background: currentColor; opacity: .55; }
.conversation-activity-elapsed { color: var(--faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.conversation-activity-silence { color: var(--muted); font-size: 11px; }
.conversation-activity-stop { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 4px; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
.conversation-activity-stop svg { width: 18px; height: 18px; }
.conversation-activity-stop:hover:not(:disabled) { color: var(--text); background: var(--surface-hover); }
.conversation-activity-stop:disabled { cursor: wait; opacity: .5; }
.conversation-activity[data-busy="true"] .conversation-activity-dot { animation: conversation-activity-pulse 1.6s ease-in-out infinite; }
@keyframes conversation-activity-pulse { 50% { opacity: .2; } }
@media (prefers-reduced-motion: reduce) { .conversation-activity[data-busy="true"] .conversation-activity-dot { animation: none; } }
</style>
