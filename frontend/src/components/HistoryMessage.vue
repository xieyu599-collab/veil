<template>
  <MarkdownMessage v-if="!parsed.sources.length" :content="parsed.text" :defer-until-visible="deferUntilVisible" />
  <div v-else class="message-content markdown-body">
    <MarkdownMessage :content="parsed.text" :defer-until-visible="deferUntilVisible" />
    <details v-if="showSources && parsed.sources.length" class="history-citations" @keydown.esc.stop="$event.currentTarget.open = false">
      <summary>{{ t('history.used', { count: parsed.sources.length }) }}</summary>
      <article v-for="source in parsed.sources" :key="source.messageId + ':' + source.start">
        <strong>{{ source.title }} · {{ t('history.' + source.role) }}</strong>
        <small>{{ source.createdAt }} · {{ source.messageId }} · {{ source.start }}</small>
        <pre>{{ source.text }}</pre>
      </article>
    </details>
  </div>
</template>
<script setup>
import { computed } from 'vue'
import MarkdownMessage from './MarkdownMessage.vue'
import { splitHistoryContext } from '../historyContext.js'
import { t } from '../i18n.js'
const props = defineProps({ content: String, deferUntilVisible: Boolean, showSources: Boolean })
const parsed = computed(() => splitHistoryContext(props.content))
</script>
<style scoped>
.history-citations { font-size: .85rem; margin-top: .6rem; }
summary { cursor: pointer; color: var(--muted); }
article { margin-top: .5rem; padding: .5rem; border: 1px solid var(--border); border-radius: 8px; }
small { display: block; color: var(--muted); overflow-wrap: anywhere; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: .4rem 0 0; }
</style>
