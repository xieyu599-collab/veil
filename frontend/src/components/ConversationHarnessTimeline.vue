<template>
  <section v-if="rows.length" class="harness-timeline" :aria-label="t('harnessTimeline.label')">
    <ol>
      <li v-for="(event, index) in rows" :key="event.id || event.seq || index">
        <p v-if="!isToolEvent(event)" class="harness-narrative">
          <ApertureOutline aria-hidden="true" />
          <span><span class="harness-kind">{{ t(event.type === 'reasoning_summary' ? 'harnessTimeline.thinking' : 'harnessTimeline.progress') }}</span><span aria-hidden="true"> · </span>{{ event.summary }}</span>
        </p>
        <details v-else class="harness-tool" @keydown.esc.stop="close($event)">
          <summary>
            <ChevronForwardOutline class="harness-chevron" aria-hidden="true" />
            <component :is="icon(event)" aria-hidden="true" />
            <span class="harness-operation" :title="event.summary || event.title">{{ t(`harnessTimeline.${actionDescription(event).kind}`) }}<span aria-hidden="true"> · </span>{{ actionDescription(event).text }}</span>
            <small v-if="exitCode(event) !== null && exitCode(event) !== 0" class="harness-exit"><i />{{ t('harnessTimeline.exitCode', { code: exitCode(event) }) }}</small>
            <small v-else-if="event.status === 'failed'" class="harness-exit"><i />{{ t('harnessTimeline.failed') }}</small>
            <small v-else-if="isRunningAction(event) && running" class="harness-active">{{ t('harnessTimeline.running') }}</small>
          </summary>
          <div class="harness-tool-detail"><pre>{{ event.detail || event.summary || t('trace.detailUnavailable') }}</pre></div>
        </details>
      </li>
    </ol>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { ApertureOutline, ChevronForwardOutline, TerminalOutline, DocumentTextOutline, SearchOutline, CreateOutline, ConstructOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'
import { logicalWorkEvents, isToolEvent, isRunningAction, actionDescription } from '../workstreamPresentation.js'
const props = defineProps({ events: { type: Array, default: () => [] }, status: { type: String, default: '' } })
const rows = computed(() => {
  const output = [], pending = new Map()
  for (const event of logicalWorkEvents(props.events)) {
    // Older saved trace capsules keep evidence IDs but lose tool-call IDs.
    // Pair each matching start with one result; repeated attempts stay distinct.
    if (isToolEvent(event) && !event.id) {
      const key = `${event.agentRunId || ''}:${event.round || ''}:${event.title || ''}:${event.summary || ''}`
      const queue = pending.get(key) || []
      if (event.type === 'tool_start') { queue.push(output.length); pending.set(key, queue) }
      else if (event.type === 'tool_result_summary' && queue.length) {
        const index = queue.shift(); output[index] = { ...output[index], ...event }; continue
      }
    }
    if (isToolEvent(event) || (['reasoning_summary', 'commentary', 'plan', 'warning'].includes(event.type) && event.summary)) output.push(event)
  }
  return output
})
const running = computed(() => ['queued', 'running', 'waiting', 'preparing'].includes(props.status))
const icon = event => ({ command: TerminalOutline, read: DocumentTextOutline, search: SearchOutline, edit: CreateOutline }[actionDescription(event).kind] || ConstructOutline)
const exitCode = event => { const value = String(event.detail || '').match(/^Exit code:\s*(-?\d+)/m); return value ? Number(value[1]) : null }
function close(event) { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() }
</script>

<style scoped>
.harness-timeline { margin: 0 0 14px; color: var(--muted); font-size: 13px; line-height: 1.65; }
.harness-timeline ol { margin: 0; padding: 0; list-style: none; }
.harness-timeline li + li { margin-top: 10px; }
.harness-timeline svg { width: 16px; height: 16px; flex: 0 0 16px; }
.harness-narrative { display: flex; align-items: flex-start; gap: 10px; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.harness-narrative > svg { margin-top: 4px; }
.harness-kind { white-space: nowrap; }
.harness-tool summary { display: flex; gap: 9px; align-items: center; list-style: none; cursor: pointer; border-radius: 6px; }
.harness-tool summary::-webkit-details-marker { display: none; }
.harness-tool summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.harness-tool[open] .harness-chevron { transform: rotate(90deg); }
.harness-operation { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.harness-exit { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; padding: 1px 8px; border-radius: 12px; background: color-mix(in srgb, var(--text) 10%, transparent); font-size: 12px; }
.harness-exit i { width: 5px; height: 5px; border-radius: 50%; background: var(--danger, #e76e75); }
.harness-active { flex-shrink: 0; animation: harness-pulse 1.8s ease-in-out infinite; }
.harness-tool-detail { margin: 8px 0 4px 25px; padding: 12px; background: color-mix(in srgb, var(--text) 4%, transparent); border-radius: 8px; }
.harness-tool-detail pre { margin: 0; max-height: 300px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@keyframes harness-pulse { 50% { opacity: .5; } }
@media (prefers-reduced-motion: reduce) { .harness-active { animation: none; } }
</style>
