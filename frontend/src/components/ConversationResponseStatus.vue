<template>
  <section v-if="queued || active || duration !== null || hasProcess || timings.length || failureReason" class="response-status" :class="{ 'response-status-inline': inlineProcess }">
    <p v-if="failureReason" class="response-process-attention" role="alert">{{ failureReason }}</p>
    <div v-if="inlineProcess && hasProcess" class="response-process-flow"><slot /></div>
    <details v-else-if="hasProcess" class="response-process-details" :open="processOpen" @toggle="syncOpen" @keydown.esc.stop.prevent="closeProcess">
      <summary>
        <ChevronForwardOutline aria-hidden="true" />
        <span class="response-process-label" :title="active ? currentActivity : undefined">{{ active ? currentActivity : t('responseStatus.process') }}</span>
        <time v-if="!active && timeLabel" class="response-processing-time">{{ timeLabel }}</time>
      </summary>
      <div v-if="processOpen" class="response-process-content"><slot /></div>
    </details>
    <time v-else-if="!active && timeLabel && !(inlineProcess && queued)" class="response-processing-time">{{ timeLabel }}</time>
    <details v-if="timings.length" class="response-timings">
      <summary>{{ t('responseStatus.timings') }}</summary>
      <dl><template v-for="item in timings" :key="item.name"><dt>{{ t(`responseStatus.timing.${item.name}`) }}</dt><dd>{{ (item.ms / 1000).toFixed(1) }}s</dd></template></dl>
    </details>
    <span v-if="stalled && !inlineProcess" class="response-no-progress" role="status">{{ t('responseStatus.noProgress', { minutes: Math.floor((now - lastProgress) / 60000) }) }}</span>
    <span v-if="!inlineProcess && active && !hasActivity" class="trace-waiting-output response-status-label"
      role="status" :aria-label="activityLabel">{{ activityLabel }}</span>
    <p v-if="attention && !processOpen && !inlineProcess" class="response-process-attention" role="alert">{{ attention.summary || attention.detail || attention.title }}</p>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, useSlots, watch } from 'vue'
import { ChevronForwardOutline } from '@vicons/ionicons5'
import { DESKTOP_ERROR_MESSAGE_KEYS, t, translateError } from '../i18n.js'
import { timestampValue } from '../conversationOrdering.js'
import { messageTraceEvents, messageTraceStatus, workstreamAnswer } from '../conversationTimelineModel.js'
import { actionLabel, executionEvents, isEmptyNarrative, isRunningAction, logicalWorkEvents, retryActivity, workstreamPreview } from '../workstreamPresentation.js'

const props = defineProps({ message: { type: Object, required: true }, inlineProcess: Boolean })
const slots = useSlots()
const processOpen = ref(false)
watch(() => props.message.id, () => { processOpen.value = false })
function syncOpen(event) { if (event.target === event.currentTarget) processOpen.value = event.target.open }
function closeProcess(event) {
  processOpen.value = false
  event.currentTarget.open = false
  event.currentTarget.querySelector('summary')?.focus()
}
const terminalLabels = {
  failed: 'failed', timeout: 'failed', 'budget-exhausted': 'failed', 'circuit-breaker': 'failed', partial: 'partial',
  stopped: 'interrupted', cancelled: 'interrupted', interrupted: 'interrupted',
}
const now = ref(Date.now())
const lastProgress = ref(Date.now())
const traceEvents = computed(() => messageTraceEvents(props.message))
const progressSignature = computed(() => JSON.stringify(traceEvents.value
  .filter(event => ['commentary', 'reasoning_summary', 'plan', 'tool_start', 'tool_update', 'tool_result_summary'].includes(event.type))
  .map(event => [event.id, event.seq, event.summary, event.detail, event.status])))
watch(progressSignature, () => { lastProgress.value = Date.now() })
const status = computed(() => messageTraceStatus(props.message))
const queued = computed(() => ['queued', 'pending'].includes(status.value))
const active = computed(() => ['running', 'in_progress', 'preparing', 'streaming', 'waiting'].includes(status.value)
  || (!status.value && !props.message.content))
const trace = computed(() => props.message.liveAgentRun || props.message.trace || {})
const failureReason = computed(() => {
  if (props.message.role === 'system' || !['failed', 'timeout'].includes(status.value)) return ''
  const code = trace.value.context?.failureCode || props.message.trace?.context?.failureCode
  return Object.hasOwn(DESKTOP_ERROR_MESSAGE_KEYS, code || '') ? translateError(code) : ''
})
const timings = computed(() => {
  const values = new Map(Object.entries(props.message.trace?.context?.timings || {}).map(([name,ms])=>[name,{name,ms}]))
  for (const event of traceEvents.value) {
    const name = String(event.title || '').replace(/^timing_/, '')
    if (['queue','document','activity','output','tools','execution'].includes(name) && Number.isFinite(Number(event.summary))) values.set(name, {name, ms: Number(event.summary)})
  }
  return [...values.values()]
})
const startedAt = computed(() => timestampValue(trace.value.startedAt)
  || timestampValue(props.message.trace?.startedAt)
  || (active.value ? timestampValue(props.message.createdAt) : 0))
const duration = computed(() => {
  if (queued.value) return null
  if (active.value) return startedAt.value ? Math.max(0, now.value - startedAt.value) : null
  const saved = props.message.elapsedMs ?? props.message.metadata?.elapsedMs
  if (saved != null && saved !== '' && Number.isFinite(Number(saved)) && Number(saved) >= 0) return Number(saved)
  const end = timestampValue(trace.value.finishedAt)
    || timestampValue(props.message.trace?.finishedAt)
  return startedAt.value && end >= startedAt.value ? end - startedAt.value : null
})
const runningEvents = computed(() => executionEvents(traceEvents.value))
const normalizedWorkEvents = computed(() => logicalWorkEvents(traceEvents.value))
const visibleWorkEvents = computed(() => workstreamPreview(traceEvents.value, status.value))
const hasActivity = computed(() => runningEvents.value.some(isRunningAction)
  || Boolean(retryActivity(traceEvents.value, status.value)))
const processEvents = computed(() => normalizedWorkEvents.value.filter(event =>
  ['commentary', 'reasoning_summary', 'plan'].includes(event.type) && !isEmptyNarrative(event)))
const hasProcess = computed(() => Boolean(slots.default) && (processEvents.value.length > 0
  || runningEvents.value.length > 0
  || visibleWorkEvents.value.some(event => event.type === 'warning')))
const attention = computed(() => visibleWorkEvents.value
  .find(event => event.type === 'warning' && !retryActivity([event], status.value)))
const currentActivity = computed(() => {
  const events = traceEvents.value
  const retry = retryActivity(events, status.value)
  if (retry) return retry.summary || retry.title
  const action = runningEvents.value.findLast(isRunningAction)
  return action ? actionLabel(action) : processEvents.value.at(-1)?.summary || activityLabel.value
})
const replying = computed(() => Boolean(workstreamAnswer(props.message)))
watch(() => props.message.content, () => { lastProgress.value = Date.now() })
const stalled = computed(() => active.value && now.value - lastProgress.value >= 60000)
const activityLabel = computed(() => t(status.value === 'preparing' ? 'responseStatus.preparing' : replying.value ? 'responseStatus.replying' : 'trace.waitingOutput'))
const timeLabel = computed(() => {
  if (queued.value) return t('responseStatus.queued')
  if (duration.value === null) return ''
  const seconds = Math.floor(duration.value / 1000)
  const units = { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60, seconds: seconds % 60 }
  const format = seconds >= 3600 ? 'hours' : seconds >= 60 ? 'minutes' : 'seconds'
  const formatted = t(`responseStatus.duration.${format}`, units)
  const state = active.value ? 'processing' : terminalLabels[status.value] || 'processed'
  return hasProcess.value && state === 'processed' ? formatted : t(`responseStatus.${state}`, { duration: formatted })
})

let timer
watch([active, startedAt], () => {
  clearInterval(timer)
  now.value = Date.now()
  if (active.value && startedAt.value) timer = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })
onBeforeUnmount(() => clearInterval(timer))
</script>

<style scoped>
.response-timings { color: var(--muted); font-size: var(--text-xs); margin: 6px 0; }
.response-timings summary { cursor: pointer; }
.response-timings dl { display: grid; grid-template-columns: max-content max-content; gap: 4px 20px; margin: 8px 0; }
.response-timings dd { margin: 0; font-variant-numeric: tabular-nums; }
</style>
