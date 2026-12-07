<template>
  <section class="message-worklog" :aria-label="t('worklog.label')">
    <div class="worklog-controls">
      <details class="execution-details trace-inline-details" :class="{ 'trace-system-details': system }" :open="open" @toggle="toggle">
        <summary>
          <component :is="activityIcon" class="worklog-event-icon" aria-hidden="true" />
          <span class="worklog-headline" :class="{ 'is-active': !terminal && showCurrent }" :title="headline">{{ headline }}</span>
          <time
            v-if="['failed', 'timeout', 'interrupted', 'partial', 'stopped', 'cancelled'].includes(status)"
            :class="{ 'worklog-run-failure': ['failed', 'timeout', 'interrupted', 'partial'].includes(status) }"
          >{{ statusLabel(status) }}</time>
          <ChevronForwardOutline class="worklog-chevron" aria-hidden="true" />
        </summary>
        <template v-if="open">
          <p v-if="summary" class="trace-inline-summary">{{ summary }}</p>
          <ol v-if="logicalEvents.length">
            <template v-for="(event, index) in logicalEvents" :key="event.evidenceId || `${event.agentRunId || ''}:${event.round || ''}:${event.id || event.seq || index}`">
              <ConversationWorklogEvent
                class="trace-inline-event" :event="event" :type-label="typeLabel" :event-title="eventTitle" :status-label="statusLabel"
              />
            </template>
          </ol>
          <p v-else class="trace-inline-empty">{{ t('trace.noEvents') }}</p>
          <button v-if="!system" class="message-trace-surface worklog-open-details" type="button" @click="$emit('inspect', $event.currentTarget)">
            <OpenOutline aria-hidden="true" />{{ t('trace.viewProcess') }}
          </button>
        </template>
      </details>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { ChevronForwardOutline, OpenOutline, CreateOutline, TerminalOutline, SearchOutline, DocumentTextOutline, ConstructOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'
import { actionDescription, actionLabel, completedExecutionEvents, executionEvents, isRunningAction, logicalWorkEvents, operationGroupLabel, retryActivity, isEmptyNarrative } from '../workstreamPresentation.js'
import ConversationWorklogEvent from './ConversationWorklogEvent.vue'

const props = defineProps({
  events: { type: Array, default: () => [] },
  summary: { type: String, default: '' },
  status: { type: String, default: '' },
  open: Boolean,
  system: Boolean,
  showCurrent: { type: Boolean, default: true },
  compactCurrent: Boolean,
  stage: Boolean,
  typeLabel: { type: Function, required: true },
  eventTitle: { type: Function, required: true },
  statusLabel: { type: Function, required: true },
})
const emit = defineEmits(['toggle', 'inspect'])
const terminal = computed(() => ['completed', 'succeeded', 'settled', 'committed', 'failed', 'stopped', 'timeout', 'interrupted', 'cancelled', 'partial', 'budget-exhausted'].includes(props.status))
const logicalEvents = computed(() => logicalWorkEvents(props.events).filter(event => !isEmptyNarrative(event)))
const actions = computed(() => executionEvents(props.events))
const operationSummary = computed(() => operationGroupLabel([
  ...completedExecutionEvents(props.events), ...actions.value.filter(isRunningAction),
]))
const latestAction = computed(() => actions.value.findLast(isRunningAction) || actions.value.at(-1))
const headline = computed(() => props.stage && logicalEvents.value.length
  ? t(`worklog.stage.${actionDescription(logicalEvents.value[0]).kind}`, { count: logicalEvents.value.length })
  : currentAction.value || operationSummary.value || t('worklog.history'))
const currentAction = computed(() => {
  if (terminal.value || !props.showCurrent) return ''
  const retry = retryActivity(props.events, props.status)
  if (retry) return retry.summary || retry.title
  const event = latestAction.value
  if (props.compactCurrent) {
    if (!event || !isRunningAction(event)) return ''
    const { kind } = actionDescription(event)
    return t(`responseStatus.tool.${kind}`)
  }
  return event ? actionLabel(event) : ''
})
const activityIcon = computed(() => {
  const kind = currentAction.value && latestAction.value ? actionDescription(latestAction.value).kind
    : actions.value.some(event => actionDescription(event).kind === 'edit') ? 'edit'
      : latestAction.value ? actionDescription(latestAction.value).kind : 'tool'
  return { edit: CreateOutline, command: TerminalOutline, search: SearchOutline, read: DocumentTextOutline, tool: ConstructOutline }[kind]
})
function toggle(event) {
  if (event.target === event.currentTarget) emit('toggle', event)
}
</script>
