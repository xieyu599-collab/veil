<template>
  <section class="conversation-progress" :data-state="state" :data-active="active || gates.length > 0" :aria-label="t('progress.title')">
    <div class="progress-heading">
      <span class="progress-state-dot" aria-hidden="true" />
      <strong>{{ title }}</strong>
      <span v-if="kinds.length" class="progress-count">{{ t('progress.participants', { completed, total: kinds.length }) }}</span>
      <button v-if="agents.length" type="button" class="progress-details" @click="$emit('open-details', $event.currentTarget)">
        {{ t('trace.viewProcess') }}<ChevronForwardOutline aria-hidden="true" />
      </button>
    </div>
    <p v-if="!compact && (active || gates.length || failed)" class="progress-description">{{ description }}</p>
    <div v-if="!compact && kinds.length > 1 && active" class="progress-participants">
      <span v-for="kind in kinds" :key="kind" :data-status="tone(latest.get(kind)?.status)">
        <i aria-hidden="true" />{{ agentLabel(kind) }}<small>{{ statusLabel(latest.get(kind)?.status || 'queued') }}</small>
      </span>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { ChevronForwardOutline } from '@vicons/ionicons5'
import { agentLabel } from '../catalog.js'
import { runStatusTone as tone } from '../conversationTimelineModel.js'
import { t } from '../i18n.js'
import { actionDescription, workstreamPreview, isToolEvent } from '../workstreamPresentation.js'

const props = defineProps({
  run: { type: Object, required: true },
  agents: { type: Array, default: () => [] },
  kinds: { type: Array, default: () => [] },
  phase: { type: String, default: '' },
  active: Boolean,
  compact: Boolean,
  gates: { type: Array, default: () => [] },
  statusLabel: { type: Function, required: true },
})
defineEmits(['open-details'])
const latest = computed(() => new Map(props.agents.map(agent => [agent.kind || agent.agentKind, agent])))
const completed = computed(() => props.kinds.filter(kind => ['completed', 'succeeded'].includes(latest.value.get(kind)?.status)).length)
const failed = computed(() => props.kinds.filter(kind => ['failed', 'timeout', 'interrupted'].includes(latest.value.get(kind)?.status)).length)
const terminalStatus = computed(() => props.run.status || (failed.value ? 'failed' : 'completed'))
const state = computed(() => props.gates.length ? 'waiting' : props.active ? 'running' : tone(terminalStatus.value))
const title = computed(() => props.gates.length
  ? t('progress.needsYou', { count: props.gates.length })
  : props.active ? props.phase || t('progress.working') : props.statusLabel(terminalStatus.value))
const description = computed(() => {
  if (props.gates.length) return t('progress.waiting')
  if (failed.value) return t(props.active ? 'progress.peerFailed' : 'progress.finishedWithIssues', { count: failed.value })
  if (!props.active) return t('progress.finished')
  const running = [...latest.value.values()].filter(agent => ['running', 'waiting'].includes(agent.status))
  const events = running.flatMap(agent => workstreamPreview(agent.events || [], agent.status).map(event => ({ agent, event })))
  const latestEvent = events.at(-1)
  if (latestEvent && isToolEvent(latestEvent.event)) return t(`responseStatus.tool.${actionDescription(latestEvent.event).kind}`)
  const summary = String(latestEvent?.event.summary || '').trim().replace(/\s+/g, ' ').slice(0, 180)
  if (summary) return `${agentLabel(latestEvent.agent.kind || latestEvent.agent.agentKind)} · ${summary}`
  if (running.some(agent => agent.output)) return t('progress.writing')
  if (running.some(agent => agent.events?.some(event => !event.title?.startsWith('timing_') || event.title === 'timing_activity'))) return t('responseStatus.thinking')
  return t('progress.preparing')
})
</script>
