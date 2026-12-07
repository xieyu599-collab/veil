<template>
  <details ref="panel" class="history-memory" @keydown.esc.stop="panel.open = false">
    <summary>{{ t('history.label') }}<span v-if="context === false"> · {{ t('history.skipOnce') }}</span><span v-else-if="autoSaved?.globalEnabled ? !autoSaved.globalExcluded : autoSaved?.enabled"> · {{ t('history.autoOn') }}</span><span v-if="context"> · {{ context.references.length }}</span></summary>
    <div class="history-memory-body">
      <label><input class="history-skip-once" type="checkbox" :checked="context === false" :disabled="busy"
        @change="emit('update:context', $event.target.checked ? false : null)" /> {{ t('history.skipOnce') }}</label>
      <p v-if="autoSaved?.globalEnabled">{{ t(autoSaved.globalExcluded ? 'memory.excludedHere' : 'memory.globalActive') }}</p>
      <template v-if="workspace.getHistorySettings && groupId && !autoSaved?.globalEnabled">
        <fieldset class="history-automatic" :disabled="busy || autoLoading || autoSaving">
          <legend>{{ t('history.autoTitle') }}</legend>
          <label><input v-model="autoEnabled" type="checkbox" /> {{ t('history.autoEnable') }}</label>
          <template v-if="autoEnabled">
            <p>{{ t('history.autoHelp') }}</p>
            <label v-for="group in groups" :key="group.id">
              <input v-model="autoGroupIds" type="checkbox" :value="group.id" /> {{ group.name || group.id }}
            </label>
          </template>
          <button type="button" :disabled="autoEnabled && !autoGroupIds.length" @click="saveAutomatic">{{ t('history.autoSave') }}</button>
          <p v-if="autoSaved">{{ t(autoDirty ? 'history.autoUnsaved' : 'history.autoSaved') }}</p>
        </fieldset>
        <p v-if="autoError" role="alert">{{ t('history.settingsError') }}</p>
      </template>
      <label><input class="history-manual-enable" v-model="enabled" type="checkbox" :disabled="busy || context === false" /> {{ t('history.enable') }}</label>
      <template v-if="enabled">
        <fieldset :disabled="busy || context === false">
          <legend>{{ t('history.scope') }}</legend>
          <label v-for="group in groups" :key="group.id">
            <input v-model="groupIds" type="checkbox" :value="group.id" /> {{ group.name || group.id }}
          </label>
        </fieldset>
        <form @submit.prevent="search">
          <label>{{ t('history.query') }}<input v-model="query" maxlength="500" /></label>
          <button type="submit" :disabled="context === false || busy || loading || !query.trim() || !groupIds.length">{{ t('history.search') }}</button>
        </form>
        <p>{{ t('history.help') }}</p>
        <p v-if="searched && !results.length && !loading">{{ t('history.empty') }}</p>
        <article v-for="hit in results" :key="hit.id">
          <label><input v-model="checked" type="checkbox" :value="hit.id"
            :disabled="context === false || busy || (!checked.includes(hit.id) && checked.length >= 3)" />
            {{ hit.title }} · {{ t('history.' + hit.role) }}</label>
          <small>{{ hit.createdAt }} · {{ hit.messageId }} · {{ hit.start }}</small>
          <pre>{{ hit.text }}</pre>
        </article>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
  </details>
</template>

<script setup>
import { ref, watch, onBeforeUnmount, onMounted, computed } from 'vue'
import { t } from '../i18n.js'

const props = defineProps({
  workspace: { type: Object, required: true },
  groups: { type: Array, required: true },
  draft: { type: String, default: '' },
  context: { type: [Object, Boolean], default: null },
  busy: Boolean,
  groupId: { type: String, default: '' },
})
const emit = defineEmits(['update:context'])
const panel = ref(null)
const enabled = ref(false)
const groupIds = ref([])
const query = ref('')
const results = ref([])
const checked = ref([])
const loading = ref(false)
const searched = ref(false)
const error = ref('')
let generation = 0
let disposed = false
onBeforeUnmount(() => { generation++; disposed = true })
const autoEnabled = ref(false)
const autoGroupIds = ref([])
const autoLoading = ref(false)
const autoSaving = ref(false)
const autoSaved = ref(null)
const autoError = ref(false)
const autoDirty = computed(() => autoSaved.value && (autoEnabled.value !== autoSaved.value.enabled
  || JSON.stringify([...autoGroupIds.value].sort()) !== JSON.stringify([...autoSaved.value.groupIds].sort())))
onMounted(async () => {
  if (!props.workspace.getHistorySettings || !props.groupId) return
  autoLoading.value = true
  try {
    const settings = await props.workspace.getHistorySettings(props.groupId)
    if (disposed) return
    autoSaved.value = settings
    autoEnabled.value = settings.enabled
    autoGroupIds.value = [...settings.groupIds]
  } catch { if (!disposed) autoError.value = true }
  finally { if (!disposed) autoLoading.value = false }
})
async function saveAutomatic() {
  autoSaving.value = true
  autoError.value = false
  try {
    const settings = await props.workspace.saveHistorySettings({
      groupId: props.groupId, enabled: autoEnabled.value, groupIds: [...autoGroupIds.value],
    })
    if (!disposed) autoSaved.value = settings
  } catch { if (!disposed) autoError.value = true }
  finally { if (!disposed) autoSaving.value = false }
}

watch(enabled, value => {
  if (value && !query.value) query.value = props.draft.slice(0, 500)
})
watch([enabled, groupIds, query], () => {
  generation++
  results.value = []
  checked.value = []
  searched.value = false
  loading.value = false
  if (props.context !== false) emit('update:context', null)
}, { deep: true, flush: 'sync' })
watch(checked, ids => {
  if (props.context === false) return
  emit('update:context', ids.length ? {
    groupIds: [...groupIds.value],
    references: results.value.filter(hit => ids.includes(hit.id)).map(({ id, hash }) => ({ id, hash })),
  } : null)
}, { deep: true })
watch(() => props.context, value => { if (!value && checked.value.length) checked.value = [] })
watch(() => props.groups.map(group => group.id).join('\0'), () => {
  groupIds.value = groupIds.value.filter(id => props.groups.some(group => group.id === id))
  autoGroupIds.value = autoGroupIds.value.filter(id => props.groups.some(group => group.id === id))
})
async function search() {
  const current = ++generation
  results.value = []
  searched.value = false
  checked.value = []
  if (props.context !== false) emit('update:context', null)
  error.value = ''
  loading.value = true
  try {
    const hits = await props.workspace.searchHistory({ groupIds: [...groupIds.value], query: query.value })
    if (current !== generation) return
    results.value = hits
    searched.value = true
  } catch {
    if (current === generation) { results.value = []; error.value = t('history.error') }
  } finally {
    if (current === generation) loading.value = false
  }
}
</script>

<style scoped>
.history-memory { margin: 0 1rem; font-size: .85rem; }
summary { cursor: pointer; }
.history-memory-body { padding: .6rem; display: grid; gap: .6rem; max-height: 36vh; overflow: auto; overscroll-behavior: contain; }
fieldset { max-height: 7rem; overflow: auto; border: 1px solid var(--border); border-radius: 8px; }
fieldset label { display: block; }
form { display: flex; gap: .5rem; align-items: end; }
form label { flex: 1; }
form input { display: block; width: 100%; }
button, form input { font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: .35rem; }
article { padding: .5rem; border: 1px solid var(--border); border-radius: 8px; }
small, p { color: var(--muted); overflow-wrap: anywhere; }
p { margin: 0; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: .4rem 0 0; }
</style>
