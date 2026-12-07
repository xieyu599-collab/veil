<template>
  <ol v-if="visible.length" class="conversation-followups" :aria-label="t('composer.followups')">
    <li v-for="item in visible" :key="item.id">
      <div><span class="followup-state">{{ t(item.status === 'paused' ? 'composer.followupPaused' : 'composer.followupQueued') }}</span>
        <p>{{ item.text || t('composer.followupImages', { count: item.attachments.length }) }}</p>
        <small v-if="item.text && item.attachments.length">{{ t('composer.followupImages', { count: item.attachments.length }) }}</small>
      </div>
      <button type="button" :disabled="pending.has(item.id)" :aria-label="t('composer.editFollowup')" :title="t('composer.editFollowup')" @click="remove(item, true)"><CreateOutline /></button>
      <button type="button" :disabled="pending.has(item.id)" :aria-label="t('composer.cancelFollowup')" :title="t('composer.cancelFollowup')" @click="remove(item, false)"><CloseOutline /></button>
    </li>
  </ol>
</template>
<script setup>
import { computed, ref } from 'vue'
import { CloseOutline, CreateOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'
const props = defineProps({ items: { type: Array, default: () => [] }, cancel: { type: Function, required: true } })
const emit = defineEmits(['edit', 'error'])
const pending = ref(new Set())
const visible = computed(() => props.items.filter(item => item.status !== 'sending'))
async function remove(item, edit) {
  pending.value = new Set([...pending.value, item.id])
  try { const value = await props.cancel(item.id, edit); if (edit) emit('edit', value) }
  catch (error) { emit('error', error) }
  finally { pending.value = new Set([...pending.value].filter(id => id !== item.id)) }
}
</script>
<style scoped>
.conversation-followups { list-style: none; padding: 0 8px; margin: 0 0 10px; max-height: 150px; overflow: auto; overscroll-behavior: contain; }
.conversation-followups li { display: flex; align-items: center; gap: 6px; padding: 8px 0; border-bottom: 1px solid var(--border); }
.conversation-followups li > div { flex: 1; min-width: 0; }
.followup-state, .conversation-followups small { color: var(--muted); font-size: 11px; }
.conversation-followups p { margin: 3px 0 0; font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.conversation-followups button { display: grid; place-items: center; flex: 0 0 28px; height: 28px; padding: 5px; border: 0; border-radius: 50%; background: transparent; color: var(--muted); cursor: pointer; }
.conversation-followups button:hover { background: var(--surface-hover); color: var(--text); }
.conversation-followups button:focus-visible { outline: 2px solid var(--focus-ring); }
.conversation-followups button svg { width: 15px; height: 15px; }
</style>
