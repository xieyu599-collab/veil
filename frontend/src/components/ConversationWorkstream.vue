<template>
  <section v-if="visibleEvents.length" class="conversation-workstream" :aria-label="t('worklog.label')">
    <ol class="workstream-list">
      <template v-for="group in groups" :key="group.key">
        <li v-if="isRetryNotice(group.events.at(-1)) && !['failed', 'timeout', 'interrupted'].includes(status)" class="workstream-retry" role="status">
          {{ group.events.at(-1).summary || group.events.at(-1).title }}
        </li>
        <li v-else-if="group.events.at(-1).type === 'warning'" class="workstream-attention" role="alert">
          <WarningOutline aria-hidden="true" />
          <div><strong>{{ t('worklog.actionRequired') }}</strong><p>{{ group.events.at(-1).summary || group.events.at(-1).detail || group.events.at(-1).title }}</p></div>
        </li>
        <li v-else-if="group.type === 'narrative'" class="workstream-narrative">
          <div class="workstream-narrative-content">
            <MarkdownMessage v-for="(event, index) in group.events" :key="event.id || event.firstSeq || event.seq || index"
              :content="event.summary" :mention-profiles="mentionProfiles" />
          </div>
        </li>
        <li v-else>
          <ConversationWorklog :events="group.events" :status="status" :show-current="!inlineTools" :stage="inlineTools" :open="expanded.has(group.key)"
            @toggle="toggleGroup(group.key, $event)" @inspect="$emit('inspect', $event)"
            :type-label="typeLabel" :event-title="eventTitle" :status-label="statusLabel" />
        </li>
      </template>
    </ol>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { t } from '../i18n.js'
import { WarningOutline } from '@vicons/ionicons5'
import { isRetryNotice, isToolEvent, workstreamPreview, operationGroups } from '../workstreamPresentation.js'
import { logicalWorkEvents, hasProgressSegments, isEmptyNarrative } from '../workstreamPresentation.js'
import ConversationWorklog from './ConversationWorklog.vue'
import MarkdownMessage from './MarkdownMessage.vue'

const props = defineProps({
  events: { type: Array, default: () => [] },
  status: { type: String, default: '' },
  typeLabel: { type: Function, required: true },
  eventTitle: { type: Function, required: true },
  statusLabel: { type: Function, required: true },
  mentionProfiles: { type: Array, default: () => [] },
  inlineTools: Boolean,
})
defineEmits(['inspect'])
const expanded = ref(new Set())
function toggleGroup(key, event) { const next = new Set(expanded.value); if (event.target.open) next.add(key); else next.delete(key); expanded.value = next }
const visibleEvents = computed(() => {
  const showTools = props.inlineTools || hasProgressSegments(props.events)
  const warnings = new Set(workstreamPreview(props.events, props.status).filter(event => event.type === 'warning').map(event => event.summary))
  return logicalWorkEvents(props.events).filter(event => !isEmptyNarrative(event)).filter(event =>
    isToolEvent(event) && showTools || ['commentary', 'reasoning_summary', 'plan'].includes(event.type) && event.summary
    || (props.inlineTools || !isRetryNotice(event) || ['failed', 'timeout', 'interrupted'].includes(props.status))
      && event.type === 'warning' && warnings.has(event.summary))
})
const groups = computed(() => operationGroups(visibleEvents.value, { compactIssues: true, stages: props.inlineTools }))
</script>
<style scoped>
.workstream-narrative { display: block; min-width: 0; }
</style>
