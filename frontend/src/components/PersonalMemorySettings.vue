<template>
  <section v-if="api" class="personal-memory-settings" aria-labelledby="personal-memory-title">
    <div class="memory-heading">
      <div><h2 id="personal-memory-title">{{ t('memory.title') }}</h2><p>{{ t('memory.help') }}</p></div>
      <button type="button" @click="openFolder">{{ t('memory.openFolder') }}</button>
    </div>
    <p class="memory-path">{{ state.dataDirectory }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="busy || !loaded">
        <label><input v-model="draft.enabled" type="checkbox" /> {{ t('memory.enable') }}</label>
        <label><input v-model="draft.summariesEnabled" type="checkbox" /> {{ t('memory.organize') }}</label>
        <div class="memory-model">
          <label>{{ t('memory.model') }}
            <select v-model="draft.model" :disabled="!draft.summariesEnabled">
              <option value="">{{ t('memory.selectModel') }}</option>
              <option v-for="model in models" :key="model.id" :value="model.id">{{ model.id }}</option>
            </select>
          </label>
          <button type="button" @click="loadModels">{{ t('memory.refreshModels') }}</button>
        </div>
        <p v-if="modelError" role="status">{{ t('memory.modelUnavailable') }}</p>
        <details>
          <summary>{{ t('memory.exclusions') }} · {{ draft.excludedGroupIds.length }}</summary>
          <div class="memory-exclusions">
            <label v-for="group in state.groups" :key="group.id"><input v-model="draft.excludedGroupIds" type="checkbox" :value="group.id" /> {{ group.name || group.id }}</label>
          </div>
        </details>
        <button type="submit" :disabled="draft.summariesEnabled && !draft.model">{{ t('memory.save') }}</button>
        <span v-if="saved" role="status">{{ t('memory.saved') }}</span>
      </fieldset>
    </form>
    <div class="memory-status" role="status">
      <span>{{ t('memory.status.' + state.status) }} · {{ t('memory.counts', { done: state.summaryCount, pending: state.pendingCount }) }}</span>
      <button type="button" :disabled="busy || !state.settings?.enabled || !state.settings?.summariesEnabled || state.status === 'processing'" @click="run">{{ t('memory.run') }}</button>
    </div>
    <p v-if="state.errorCode" role="status">{{ t('memory.issue.' + state.errorCode) }}</p>
    <p v-if="state.deferredCount">{{ t('memory.deferred', { count: state.deferredCount }) }}</p>
    <p v-if="state.partialCount">{{ t('memory.partialCount', { count: state.partialCount }) }}</p>
    <p v-if="error" role="alert">{{ t('memory.error') }}</p>
    <p>{{ t('memory.boundary') }}</p>
    <details v-if="state.summaries?.length">
      <summary>{{ t('memory.recent') }}</summary>
      <article v-for="row in state.summaries" :key="row.id">
        <strong>{{ state.groups.find(group => group.id === row.groupId)?.name || row.groupId }}</strong>
        <small>{{ t('memory.draft') }} · {{ row.model }} · {{ row.createdAt }}</small>
        <p v-if="row.rejectedCount">{{ t('memory.partial', { count: row.rejectedCount }) }}</p>
        <p>{{ row.summary }}</p>
        <details v-for="item in row.memories" :key="item.sourceId + item.text">
          <summary>{{ t('memory.kind.' + item.kind) }} · {{ item.text }}</summary>
          <blockquote>{{ item.quote }}</blockquote><small>{{ item.sourceId }} · {{ t('memory.role.' + item.role) }}</small>
        </details>
      </article>
    </details>
  </section>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'
const api = desktopApi()?.personalMemory
const state = ref({ status: 'idle', summaryCount: 0, pendingCount: 0, groups: [], summaries: [] })
const draft = ref({ enabled: false, summariesEnabled: false, model: '', excludedGroupIds: [] })
const models = ref([]), busy = ref(false), loaded = ref(false), error = ref(false), modelError = ref(false), saved = ref(false)
let timer, disposed = false
watch(draft, () => { saved.value = false }, { deep: true })
onBeforeUnmount(() => { disposed = true; clearInterval(timer) })
async function refresh() {
  if (!api) return
  try { const value = await api.get(); if (!disposed) { state.value = value; if (!loaded.value) { draft.value = { ...value.settings, excludedGroupIds: [...value.settings.excludedGroupIds] }; loaded.value = true } } }
  catch { if (!disposed) error.value = true }
}
async function loadModels() {
  modelError.value = false
  try { const value = await api.catalog(); if (!disposed) { models.value = value; if (!draft.value.model && value.length) draft.value.model = value[0].id } }
  catch { if (!disposed) modelError.value = true }
}
onMounted(async () => {
  if (!api) return
  await Promise.all([refresh(), loadModels()])
  if (!draft.value.model && models.value.length) draft.value.model = models.value[0].id
  if (!disposed) timer = setInterval(refresh, 5000)
})
async function save() {
  busy.value = true; error.value = false; saved.value = false
  try { const value = await api.save({ ...draft.value, excludedGroupIds: [...draft.value.excludedGroupIds] }); if (!disposed) { state.value = value; saved.value = true } }
  catch { if (!disposed) error.value = true }
  finally { if (!disposed) busy.value = false }
}
async function run() {
  busy.value = true; error.value = false
  try { const value = await api.run(); if (!disposed) state.value = value }
  catch { if (!disposed) error.value = true }
  finally { if (!disposed) busy.value = false }
}
async function openFolder() { try { const failure = await api.openFolder(); if (failure) error.value = true } catch { error.value = true } }
</script>

<style scoped>
.personal-memory-settings { display:grid; gap:12px; padding:18px 0; border-top:1px solid var(--border); }
h2 { margin:0; font-size:14px; color:var(--text); } p, small { margin:0; color:var(--muted); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
.memory-heading,.memory-status,.memory-model { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
fieldset { border:0; margin:0; padding:0; display:grid; gap:12px; min-width:0; }
label { display:block; font-size:13px; } input { accent-color:var(--accent); } button,select { font:inherit; color:var(--text); background:var(--surface-raised); border:1px solid var(--border); border-radius:8px; padding:7px 11px; max-width:100%; }
button { cursor:pointer; width:fit-content; } button:disabled { opacity:.5; cursor:default; } summary { cursor:pointer; font-size:13px; overflow-wrap:anywhere; }
.memory-exclusions { max-height:180px; overflow:auto; display:grid; gap:8px; padding:12px 0; }
article { display:grid; gap:8px; padding:12px 0; border-bottom:1px solid var(--border); } blockquote { margin:8px 0; padding-left:12px; border-left:2px solid var(--border); white-space:pre-wrap; font-size:12px; overflow-wrap:anywhere; }
.memory-path { font-family:monospace; } .memory-status { font-size:12px; }
</style>
