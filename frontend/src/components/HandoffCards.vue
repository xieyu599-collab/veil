<template>
  <details class="handoff" ref="panel" @toggle="onToggle" @keydown.esc.stop="close">
    <summary>{{ t('handoff.label') }}</summary>
    <div v-if="ready" class="handoff-body">
      <label>{{ t('handoff.mode') }}
        <select v-model="selection" @change="checked = selectedCard?.entries.map(e => e.kind) || []">
          <option value="">{{ t('handoff.edit') }}</option>
          <option v-for="card in cards" :key="card.groupId" :value="card.groupId">{{ card.title }} · v{{ card.revision }}</option>
        </select>
      </label>
      <template v-if="selectedCard">
        <label v-for="entry in selectedCard.entries" :key="entry.kind">
          <input v-model="checked" type="checkbox" :value="entry.kind" />
          <strong>{{ t('handoff.' + entry.kind) }}</strong> {{ entry.text }}
        </label>
        <button type="button" :disabled="!checked.length" @click="insert">{{ t('handoff.insert') }}</button>
      </template>
      <template v-else>
        <details>
          <summary>{{ t('handoff.ask') }}</summary>
          <label v-for="m in sources" :key="m.id">
            <input v-model="evidenceIds" type="checkbox" :value="m.id" />
            {{ m.content.slice(0, 100) }}
          </label>
          <button type="button" :disabled="!evidenceIds.length" @click="ask">{{ t('handoff.insert') }}</button>
        </details>
        <button v-if="proposal" type="button" @click="applyProposal">{{ t('handoff.review') }}</button>
        <label>{{ t('handoff.title') }} <input v-model="title" maxlength="100" /></label>
        <label v-for="entry in rows" :key="entry.kind">{{ t('handoff.' + entry.kind) }}
          <select v-model="entry.sourceId" @change="fromSource(entry)">
            <option value="">{{ t('handoff.manual') }}</option>
            <option v-for="m in sources" :key="m.id" :value="m.id">{{ m.content.slice(0, 90) }}</option>
          </select>
          <textarea v-model="entry.text" rows="2" maxlength="2000"></textarea>
        </label>
        <button type="button" :disabled="saving || !title.trim() || !rows.some(e => e.text.trim())" @click="save">{{ t('handoff.save') }}</button>
      </template>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </details>
</template>

<script setup>
import { computed, ref } from 'vue'
import { t } from '../i18n.js'
import { readHandoffProposal } from '../handoffProposal.js'

const props = defineProps(['workspace', 'group', 'messages'])
const emit = defineEmits(['insert'])
const panel = ref(null), cards = ref([]), rows = ref([]), title = ref(''), selection = ref('')
const ready = ref(false), saving = ref(false), error = ref(''), checked = ref([])
const sources = computed(() => props.messages.filter(m => m.groupId === props.group.id
  && ['agent', 'user'].includes(m.role) && typeof m.content === 'string' && m.content.trim()).reverse())
const selectedCard = computed(() => cards.value.find(c => c.groupId === selection.value))
const evidenceIds = ref([])
const proposal = computed(() => {
  for (const message of sources.value) {
    const parsed = readHandoffProposal(message, sources.value)
    if (parsed) return parsed
  }
  return null
})
function applyProposal() {
  for (const entry of proposal.value || []) Object.assign(rows.value.find(e => e.kind === entry.kind), entry)
}
function ask() {
  const evidence = sources.value.filter(m => evidenceIds.value.includes(m.id)).reverse()
    .map(m => ({ sourceId: m.id, role: m.role, excerpt: m.content.slice(0, 2000) }))
  emit('insert', [t('handoff.prompt'), '{"type":"veil-handoff","entries":[{"kind":"decision|verified|next","text":"…","sourceId":"…"}]}',
    JSON.stringify(evidence)].join('\n'))
  close()
}
const ownCard = computed(() => cards.value.find(c => c.groupId === props.group.id))

async function onToggle() {
  if (!panel.value?.open) return
  ready.value = false
  error.value = ''
  try {
    cards.value = await props.workspace.listHandoffs()
    selection.value = ''
    evidenceIds.value = []
    title.value = ownCard.value?.title || props.group.name || ''
    rows.value = ['decision', 'verified', 'next'].map(kind => ({
      kind, text: '', sourceId: '', ...ownCard.value?.entries.find(e => e.kind === kind),
    }))
    ready.value = true
  } catch { error.value = t('handoff.error') }
}
function close() { if (panel.value) panel.value.open = false }
function fromSource(entry) {
  const source = sources.value.find(m => m.id === entry.sourceId)
  if (source) entry.text = source.content.slice(0, 2000)
}
async function save() {
  saving.value = true
  try {
    await props.workspace.saveHandoff({
      groupId: props.group.id, revision: ownCard.value?.revision || 0, title: title.value,
      entries: rows.value.filter(e => e.text.trim()).map(e => ({ ...e })),
    })
    close()
  } catch { error.value = t('handoff.error') }
  finally { saving.value = false }
}
function insert() {
  const card = selectedCard.value
  const lines = card.entries.filter(e => checked.value.includes(e.kind))
    .map(e => t('handoff.' + e.kind) + ' — ' + e.text)
  emit('insert', [t('handoff.label') + ' · ' + card.title + ' · v' + card.revision, ...lines].join('\n'))
  close()
}
</script>

<style scoped>
.handoff { margin: 0 1rem; font-size: .85rem; min-height: 1.4rem; }
summary { cursor: pointer; }
.handoff-body { display: grid; gap: .5rem; padding: .5rem; max-height: 34vh; overflow: auto; overscroll-behavior: contain; }
label { display: block; }
textarea, select, input:not([type=checkbox]) { display: block; width: 100%; font: inherit; color: inherit; background: var(--panel); }
button { justify-self: start; cursor: pointer; }
</style>
