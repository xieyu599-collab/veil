<template>
  <div v-if="bridge && rows.length" ref="root" class="agent-model-controls" :class="{ settings, compact }">
    <template v-if="compact">
      <button class="agent-model-trigger" type="button" :title="t('models.configure')" :aria-label="t('models.configure')"
        aria-haspopup="dialog" :aria-expanded="open ? 'true' : 'false'" @click="open = !open">
        <OptionsOutline />
      </button>
      <section v-if="open" class="agent-model-popover" role="dialog" :aria-label="t('models.panelTitle')">
        <header>{{ t('models.panelTitle') }}</header>
        <div v-for="row in rows" :key="row.kind" class="agent-model-row">
          <span class="agent-model-label">{{ agentLabel(row.kind) }}</span>
          <QuietSelect v-if="row.kind === 'hermes'" :model-value="row.state.source || 'online'" class="agent-model-source" :disabled="row.state.saving"
            :label="t('models.hermesMode')" :options="hermesModes" @change="changeHermesMode(row, $event)" />
          <QuietSelect v-if="row.kind === 'codex'" v-model="codexSource" class="agent-model-source" :disabled="Boolean(boundCodexSource)" :label="t('models.source')" :options="sourceOptions" />
          <QuietSelect :model-value="row.value" class="agent-model-select" :disabled="row.state.loading || row.state.saving || row.state.supported === false"
            :label="t('models.select', { agent: agentLabel(row.kind) })" :title="t('models.nextSend')" :options="modelOptions(row)" @change="changeModel(row, $event)" />
          <QuietSelect v-if="row.efforts.length" :model-value="row.state.effort || ''" class="agent-model-effort" :disabled="row.state.saving || row.state.loading"
            :label="t('models.effort')" :options="effortOptions(row)" @change="changeEffort(row, $event)" />
          <button class="model-catalog-action" type="button" :disabled="row.state.loading || row.state.saving" :title="t('models.refresh')" :aria-label="t('models.refresh')" @click="load(row.query, true)"><RefreshOutline /></button>
          <button v-if="canAddModel(row)" class="model-catalog-action" type="button" :title="t('models.custom')" :aria-label="t('models.custom')" @click="startCustom(row)"><AddOutline /></button>
          <form v-if="customKind === row.kind" class="custom-model-form" @submit.prevent="addCustom(row)" @keydown.esc.stop.prevent="customKind = ''">
            <input v-model="customId" :aria-label="t('models.customPlaceholder')" :placeholder="t('models.customPlaceholder')" maxlength="200" spellcheck="false" autocomplete="off" />
            <button type="submit" :disabled="row.state.saving || !customId.trim()">{{ t('common.save') }}</button>
            <small :role="customError ? 'alert' : undefined">{{ t(customError ? 'models.customInvalid' : 'models.customHint') }}</small>
          </form>
          <small v-if="row.state.saveError" role="alert">{{ t('models.saveError') }}</small>
          <small v-if="row.kind === 'hermes' && row.state.source === 'local'">{{ t(`models.local.${row.state.runtimeStatus || 'idle'}`) }}</small>
          <small v-else-if="row.state.error || row.state.warning">{{ t(row.state.warning ? 'models.workbuddyReadError' : 'models.readError') }} <button type="button" @click="load(row.query, true)">{{ t('models.retry') }}</button></small>
          <small v-else-if="row.state.supported === false || (!row.state.loading && !row.state.models.length)">{{ t('models.empty') }}</small>
          <small v-if="row.state.nativeSession && row.state.nativeModel" class="agent-model-native">{{ t('models.nativeSession', { model: nativeLabel(row) }) }}</small>
        </div>
        <p class="agent-model-hint">{{ t('models.nextSend') }}</p>
      </section>
    </template>
    <template v-else>
      <div v-for="row in rows" :key="row.kind" class="agent-model-row">
        <span class="agent-model-label">{{ agentLabel(row.kind) }}</span>
        <QuietSelect v-if="row.kind === 'hermes'" :model-value="row.state.source || 'online'" class="agent-model-source" :disabled="row.state.saving"
          :label="t('models.hermesMode')" :options="hermesModes" @change="changeHermesMode(row, $event)" />
        <QuietSelect v-if="row.kind === 'codex'" v-model="codexSource" class="agent-model-source" :disabled="Boolean(boundCodexSource)" :label="t('models.source')" :options="sourceOptions" />
        <QuietSelect :model-value="row.value" class="agent-model-select" :disabled="row.state.loading || row.state.saving || row.state.supported === false"
          :label="t('models.select', { agent: agentLabel(row.kind) })" :title="t('models.nextSend')" :options="modelOptions(row)" @change="changeModel(row, $event)" />
        <QuietSelect v-if="row.efforts.length" :model-value="row.state.effort || ''" class="agent-model-effort" :disabled="row.state.saving || row.state.loading"
          :label="t('models.effort')" :options="effortOptions(row)" @change="changeEffort(row, $event)" />
        <button class="model-catalog-action" type="button" :disabled="row.state.loading || row.state.saving" :title="t('models.refresh')" :aria-label="t('models.refresh')" @click="load(row.query, true)"><RefreshOutline /></button>
        <button v-if="canAddModel(row)" class="model-catalog-action" type="button" :title="t('models.custom')" :aria-label="t('models.custom')" @click="startCustom(row)"><AddOutline /></button>
        <form v-if="customKind === row.kind" class="custom-model-form" @submit.prevent="addCustom(row)" @keydown.esc.stop.prevent="customKind = ''">
          <input v-model="customId" :aria-label="t('models.customPlaceholder')" :placeholder="t('models.customPlaceholder')" maxlength="200" spellcheck="false" autocomplete="off" />
          <button type="submit" :disabled="row.state.saving || !customId.trim()">{{ t('common.save') }}</button>
          <small :role="customError ? 'alert' : undefined">{{ t(customError ? 'models.customInvalid' : 'models.customHint') }}</small>
        </form>
        <small v-if="row.state.saveError" role="alert">{{ t('models.saveError') }}</small>
        <small v-if="row.kind === 'hermes' && row.state.source === 'local'">{{ t(`models.local.${row.state.runtimeStatus || 'idle'}`) }}</small>
        <small v-else-if="row.state.error || row.state.warning">{{ t(row.state.warning ? 'models.workbuddyReadError' : 'models.readError') }} <button type="button" @click="load(row.query, true)">{{ t('models.retry') }}</button></small>
        <small v-else-if="row.state.supported === false || (!row.state.loading && !row.state.models.length)">{{ t('models.empty') }}</small>
        <small v-if="row.state.nativeSession && row.state.nativeModel" class="agent-model-native">{{ t('models.nativeSession', { model: nativeLabel(row) }) }}</small>
      </div>
      <p v-if="settings" class="agent-model-hint">{{ t('models.defaultHint') }}</p>
      <p v-else-if="running" class="agent-model-hint">{{ t('models.nextSend') }}</p>
    </template>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AddOutline, OptionsOutline, RefreshOutline } from '@vicons/ionicons5'
import { agentLabel } from '../catalog.js'
import { t } from '../i18n.js'
import { desktopApi } from '../desktop.js'
import { selectableAgentKinds, useAgentModels } from '../composables/useAgentModels.js'
import QuietSelect from './QuietSelect.vue'

const props = defineProps({ kinds: { type: Array, default: () => [] }, groupId: { type: String, default: '' },
  settings: Boolean, running: Boolean, compact: Boolean })
const root = ref(null)
const open = ref(false)
const customKind = ref('')
const customId = ref('')
const customError = ref(false)
const codexSource = ref('account')
const boundCodexSource = ref('')
watch(() => props.groupId, async id => {
  boundCodexSource.value = ''
  if (!id || !props.kinds.includes('codex')) return
  try {
    const status = await desktopApi()?.codexDesktop?.status?.(id)
    if (id === props.groupId && status?.source) { boundCodexSource.value = status.source; codexSource.value = status.source }
  } catch { /* source discovery is retried on the next group selection */ }
}, { immediate: true })
const sourceOptions = computed(() => ['account', 'relay'].map(value => ({ value, label: t(`models.${value}`) })))
const hermesModes = computed(() => ['online', 'local'].map(value => ({ value, label: t(`models.hermes.${value}`) })))
function modelOptions(row) {
  return [
    ...(props.groupId ? [{ value: '__inherit__', label: t(row.kind === 'workbuddy' ? 'models.workbuddyInherit' : 'models.inherit') + (row.state.inherited && row.state.modelId ? ` · ${row.state.modelId}` : '') }] : []),
    { value: '', label: t(row.state.loading ? 'models.loading' : row.kind === 'workbuddy' ? 'models.workbuddyNative' : 'models.native') },
    ...(row.state.modelId && !row.state.models.some(model => model.id === row.state.modelId) ? [{ value: row.state.modelId, label: `${row.state.modelId} · ${t(row.state.custom ? 'models.customTag' : 'models.unavailable')}`, disabled: !row.state.custom }] : []),
    ...row.state.models.map(model => ({ value: model.id, label: model.name
      + (row.kind === 'workbuddy' && row.state.models.some(other => other.id !== model.id && other.name === model.name) ? ` · ${model.id}` : '')
      + (row.kind === 'workbuddy' && model.modelSource === 'custom' ? ` · ${t('models.customTag')}` : '') })),
  ]
}
function effortOptions(row) { return [{ value: '', label: t('models.effortNative') }, ...row.efforts.map(value => ({ value, label: t(`models.effort.${value}`) }))] }
function nativeLabel(row) { return row.state.models.find(model => model.id === row.state.nativeModel)?.name || row.state.nativeModel }
const { bridge, entry, load, save } = useAgentModels()
const queries = computed(() => [...new Set(props.kinds)].filter(kind => selectableAgentKinds.has(kind)).map(kind => ({
  kind, groupId: props.groupId, ...(kind === 'codex' ? { source: codexSource.value } : {}),
})))
const rows = computed(() => queries.value.map(query => {
  const state = entry(query) || { loading: true, models: [] }
  return { kind: query.kind, query, state, value: state.nativeFollow ? '' : state.inherited ? '__inherit__' : state.modelId || '',
    efforts: state.models.find(model => model.id === state.modelId)?.efforts || [] }
}))
watch(queries, values => { for (const query of values) void load(query) }, { immediate: true })
// A settings change may have invalidated an inherited cached value.
watch(rows, values => { for (const row of values) if (!entry(row.query)) void load(row.query) })
watch(() => [props.groupId, ...props.kinds], () => { open.value = false })
// Native workspace menus can also switch models. Re-read when the model
// popover opens or a reply finishes; no polling during streaming or startup.
function refreshNativeSession() {
  for (const query of queries.value) if ((query.kind === 'deepseek-harness' && query.groupId) || query.kind === 'hermes') void load(query, true)
}
watch(open, value => { if (value) refreshNativeSession() })
watch(() => props.running, (value, previous) => { if (previous && !value) refreshNativeSession() })
// Refresh metadata only while an explicitly selected local model is loading.
let localStatusTimer
watch(rows, values => {
  clearTimeout(localStatusTimer)
  const row = values.find(row => row.kind === 'hermes' && row.state.source === 'local' && row.state.runtimeStatus === 'loading' && !row.state.loading)
  if (row) localStatusTimer = setTimeout(() => void load(row.query, true), 1500)
})
function handleOutsidePointer(event) {
  const menu = event.target.closest?.('.quiet-select-menu')
  if (menu && [...(root.value?.querySelectorAll('.quiet-select') || [])].some(trigger => trigger.getAttribute('aria-controls') === menu.id)) return
  if (open.value && !root.value?.contains(event.target)) open.value = false
}
function handleKeydown(event) {
  if (open.value && event.key === 'Escape') {
    open.value = false
    root.value?.querySelector('.agent-model-trigger')?.focus()
  }
}
onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointer)
  document.addEventListener('keydown', handleKeydown)
})
onBeforeUnmount(() => {
  clearTimeout(localStatusTimer)
  document.removeEventListener('pointerdown', handleOutsidePointer)
  document.removeEventListener('keydown', handleKeydown)
})
function changeModel(row, modelId) {
  void save(row.query, { modelId: modelId === '__inherit__' ? '' : modelId, effort: '', inherit: modelId === '__inherit__' })
}
function changeEffort(row, effort) { void save(row.query, { modelId: row.state.modelId, effort, inherit: false }) }
function changeHermesMode(row, mode) { void save(row.query, { mode }) }
function canAddModel(row) { return ['codex', 'claude'].includes(row.kind) && row.state.supported !== false }
async function startCustom(row) {
  customKind.value = customKind.value === row.kind ? '' : row.kind
  customId.value = row.state.custom ? row.state.modelId : ''
  customError.value = false
  await nextTick()
  root.value?.querySelector('.custom-model-form input')?.focus()
}
async function addCustom(row) {
  const modelId = customId.value.trim()
  customError.value = !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/.test(modelId)
  if (customError.value || row.state.saving) return
  await save(row.query, { modelId, effort: '', inherit: false, custom: true })
  if (!entry(row.query)?.saveError) customKind.value = ''
}
</script>

<style scoped>
.agent-model-controls { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 7px 12px 2px; min-width: 0; }
.agent-model-controls.compact { position: relative; padding: 0; }
.agent-model-trigger { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid transparent; border-radius: var(--radius-sm, 5px); background: transparent; color: var(--muted); cursor: pointer; }
.agent-model-trigger:hover, .agent-model-trigger[aria-expanded="true"] { background: var(--surface-hover); color: var(--text); }
.agent-model-trigger:focus-visible { outline: 2px solid var(--accent, #85a8ff); outline-offset: 1px; }
.agent-model-trigger svg { width: 18px; height: 18px; }
.agent-model-popover { position: absolute; z-index: 30; left: 0; bottom: calc(100% + 8px); width: min(360px, calc(100vw - 32px)); display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--border, #ffffff14); border-radius: 7px; background: var(--surface-raised); box-shadow: 0 10px 30px #0005; }
.agent-model-popover header { color: var(--text); font-size: 13px; font-weight: 600; }
.agent-model-popover .agent-model-row { padding-top: 6px; border-top: 1px solid var(--border, #ffffff0b); }
.agent-model-popover .agent-model-hint { margin-top: 2px; }
.agent-model-row { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; max-width: 100%; }
.agent-model-label { font-size: 12px; font-weight: 600; color: var(--muted); }
.quiet-select { max-width: 220px; }
.agent-model-row small { font-size: 11px; color: var(--muted); }
.agent-model-native { width: 100%; overflow-wrap: anywhere; }
.agent-model-row small[role=alert] { color: var(--danger, #e78a8a); }
.agent-model-row small button { color: inherit; font: inherit; background: none; border: 0; text-decoration: underline; cursor: pointer; }
.model-catalog-action { display: inline-grid; place-items: center; width: 26px; height: 26px; padding: 5px; border: 0; border-radius: 9px; color: var(--muted); background: transparent; cursor: pointer; }
.model-catalog-action:hover { background: var(--surface-hover); color: var(--text); }
.model-catalog-action:disabled { opacity: .4; cursor: default; }
.model-catalog-action svg { width: 14px; height: 14px; }
.custom-model-form { display: flex; flex-wrap: wrap; gap: 6px; width: 100%; padding: 5px 0; }
.custom-model-form input { flex: 1; min-width: 100px; padding: 7px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; }
.custom-model-form button { padding: 5px 10px; border: 0; border-radius: 10px; background: var(--surface-hover); color: var(--text-soft); font: inherit; font-size: 12px; cursor: pointer; }
.custom-model-form small { width: 100%; line-height: 1.6; }
.agent-model-hint { margin: 0; width: 100%; color: var(--muted); font-size: 11px; line-height: 1.5; }
.settings { padding: 10px 14px; border-top: 1px solid var(--border, #ffffff0b); }
@media (max-width: 600px) { .agent-model-controls { gap: 5px; } .quiet-select { max-width: 160px; } }
</style>
