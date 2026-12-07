<template>
  <li class="workstream-tool-group">
    <details @toggle="expanded = $event.currentTarget.open">
      <summary><ConstructOutline aria-hidden="true" /><span>{{ operationGroupLabel(events) }}</span><ChevronForwardOutline class="worklog-chevron" aria-hidden="true" /></summary>
      <ol v-if="expanded">
        <ConversationWorklogEvent v-for="(event, index) in events" :key="event.id || event.evidenceId || event.firstSeq || event.seq || index" :event="event" :type-label="typeLabel" :event-title="eventTitle" :status-label="statusLabel" />
      </ol>
    </details>
  </li>
</template>

<script setup>
import { ref } from 'vue'
import { ChevronForwardOutline, ConstructOutline } from '@vicons/ionicons5'
import { operationGroupLabel } from '../workstreamPresentation.js'
import ConversationWorklogEvent from './ConversationWorklogEvent.vue'
defineProps({ events: { type: Array, required: true }, typeLabel: Function, eventTitle: Function, statusLabel: Function })
const expanded = ref(false)
</script>
