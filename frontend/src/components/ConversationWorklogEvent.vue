<template>
  <li v-if="!isEmptyNarrative(event)" class="worklog-event" :data-running="isRunningAction(event)" :data-issue="issue">
    <details class="trace-inline-event-disclosure" @toggle="expanded = $event.currentTarget.open" @keydown.esc.stop="closeDetails">
      <summary>
        <component :is="icon" class="worklog-event-icon" aria-hidden="true" />
        <span v-if="isToolEvent(event)" class="worklog-action" :title="actionLabel(event)">{{ actionLabel(event) }}</span>
        <span v-else>
          <strong>{{ typeLabel(event.type) }}</strong>
          <small v-if="eventTitle(event)" :title="eventTitle(event)">{{ eventTitle(event) }}</small>
        </span>
        <small v-if="issue" class="compact-tool-issue">{{ statusLabel(event.status) }}</small>
        <ChevronForwardOutline class="worklog-chevron" aria-hidden="true" />
      </summary>
      <div v-if="expanded" class="trace-inline-event-body">
        <p v-if="event.summary" class="worklog-event-summary">
          {{ hasUnhelpfulActionSummary(event) ? actionDescription(event).text : event.summary }}
        </p>
        <pre v-if="event.detail">{{ event.detail }}</pre>
        <p v-if="!event.summary && !event.detail" class="trace-inline-empty">{{ t('trace.detailUnavailable') }}</p>
      </div>
    </details>
  </li>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ChevronForwardOutline, ListOutline, TerminalOutline, WarningOutline, ChatbubbleEllipsesOutline, CreateOutline, SearchOutline, DocumentTextOutline, ConstructOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'
import { actionDescription, actionLabel, hasNoMatches, hasUnhelpfulActionSummary, isRunningAction, isToolEvent, isEmptyNarrative } from '../workstreamPresentation.js'

const props = defineProps({
  event: { type: Object, required: true },
  typeLabel: { type: Function, required: true },
  eventTitle: { type: Function, required: true },
  statusLabel: { type: Function, required: true },
})
const expanded = ref(false)
const issue = computed(() => !hasNoMatches(props.event) && ['failed', 'timeout', 'interrupted', 'partial'].includes(props.event.status))
function closeDetails(event) { const details = event.currentTarget; details.open = false; expanded.value = false; details.querySelector('summary')?.focus() }
// Use recorded event types, never infer a file edit or command from answer text.
const icon = computed(() => props.event.type === 'warning' ? WarningOutline
  : props.event.type === 'plan' ? ListOutline
    : props.event.type === 'reasoning_summary' ? ChatbubbleEllipsesOutline
      : { edit: CreateOutline, read: DocumentTextOutline, search: SearchOutline, command: TerminalOutline, tool: ConstructOutline }[actionDescription(props.event).kind])
</script>
<style scoped>
.worklog-event .trace-inline-event-disclosure > summary {
  display: flex; justify-content: flex-start; align-items: center; gap: 6px;
  width: fit-content; max-width: 100%; min-height: 24px; padding: 2px 0;
  color: var(--muted); font-size: 12px; line-height: 1.5;
  background: transparent; border: 0; list-style: none; cursor: pointer;
}
.worklog-event summary::-webkit-details-marker { display: none; }
.worklog-event .worklog-action { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.worklog-event .worklog-event-icon { flex: 0 0 14px; width: 14px; height: 14px; }
.worklog-event .worklog-chevron { flex: 0 0 10px; width: 10px; height: 10px; opacity: .65; }
.worklog-event .compact-tool-issue { flex: 0 0 auto; color: var(--muted); font-size: 11px; }
.worklog-event summary:hover { color: var(--text); }
.worklog-event summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
.worklog-event .trace-inline-event-body { padding: 6px 0 10px 20px; }
.worklog-event .trace-inline-event-body pre { overflow: auto; max-height: 260px; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
