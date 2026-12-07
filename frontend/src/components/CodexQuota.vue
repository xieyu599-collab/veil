<template>
  <section v-if="bridge" class="codex-quota" :class="{ compact: collapsed }" @keydown.esc.stop="open = false">
    <button class="quota-summary" type="button" :aria-expanded="open" :aria-label="t('quota.title')" :title="summary" @click="toggle">
      <svg class="quota-mini-ring" viewBox="0 0 32 32" aria-hidden="true">
        <circle v-for="(_, index) in Math.max(1, windows.slice(0, 2).length)" :key="`mini-track-${index}`" cx="16" cy="16" :r="12 - index * 5" class="quota-track" />
        <circle v-for="(window, index) in windows.slice(0, 2)" :key="index" cx="16" cy="16" :r="12 - index * 5" class="quota-value" :class="{ secondary: index === 1, low: window.remaining <= 10 }" pathLength="100" :stroke-dasharray="`${window.remaining} 100`" />
      </svg>
      <span v-if="!collapsed" class="quota-summary-copy"><span>{{ sourceLabel }}</span><small>{{ summary }}</small></span>
      <ChevronDownOutline v-if="!collapsed" class="quota-chevron" :class="{ expanded: open }" aria-hidden="true" />
    </button>
    <div v-if="open && !collapsed" class="quota-details">
      <header><strong>{{ t('quota.title') }}</strong><button type="button" class="quota-refresh" :disabled="loading" :title="t('quota.refresh')" :aria-label="t('quota.refresh')" @click="refresh"><RefreshOutline :class="{ spinning: loading }" /></button></header>
      <div class="quota-account"><span>ChatGPT <b v-if="quota.plan">{{ planLabel }}</b></span><span>{{ t('quota.local') }}</span></div>
      <div v-if="windows.length" class="quota-meter">
        <svg viewBox="0 0 88 88" class="quota-large-ring" aria-hidden="true">
          <circle v-for="(_, index) in windows.slice(0, 2)" :key="`track-${index}`" cx="44" cy="44" :r="36 - index * 10" class="quota-track" />
          <circle v-for="(window, index) in windows.slice(0, 2)" :key="index" cx="44" cy="44" :r="36 - index * 10" class="quota-value" :class="{ secondary: index === 1, low: window.remaining <= 10 }" pathLength="100" :stroke-dasharray="`${window.remaining} 100`" />
        </svg>
        <div class="quota-windows">
          <div v-for="(window, index) in windows.slice(0, 2)" :key="index" class="quota-window" :class="{ secondary: index === 1, low: window.remaining <= 10 }">
            <div><span>{{ windowLabel(window) }}</span><strong>{{ percent(window.remaining) }}<small>%</small></strong></div>
            <small>{{ resetLabel(window.resetsAt) }}</small>
          </div>
        </div>
      </div>
      <p v-else class="quota-empty">{{ loading ? t('quota.loading') : t('quota.unknown') }}</p>
      <details v-if="extraBuckets.length" class="quota-extra"><summary>{{ t('quota.more') }}</summary><div v-for="bucket in extraBuckets" :key="bucket.id"><strong>{{ bucket.name || bucket.id }}</strong><p v-for="(window, index) in bucket.windows" :key="index">{{ windowLabel(window) }} · {{ percent(window.remaining) }}% · {{ resetLabel(window.resetsAt) }}</p></div></details>
      <p class="quota-status" :class="{ stale: quota.status === 'stale' || quota.status === 'error' }" role="status">{{ statusLabel }}</p>
      <label class="quota-mode"><span>{{ t('quota.strategy') }}</span><QuietSelect :model-value="quota.mode" :options="modeOptions" :label="t('quota.strategy')" :disabled="saving || quota.running" @change="setMode" /></label>
      <button v-if="bridge.selectRelay" class="secondary-button compact" type="button" :disabled="saving || quota.running" @click="selectRelay">{{ t('quota.selectRelay') }}</button>
      <p v-if="quota.relayAvailable" class="quota-mode-note">{{ t('quota.autoSyncHint') }}</p>
      <p class="quota-mode-note">{{ quota.running ? t('quota.nextTask') : t('quota.fallbackHint') }}</p>
      <form v-if="bridge.setProxy" class="quota-proxy" @submit.prevent="saveProxy">
        <label>{{ t('quota.proxy') }}<input v-model="proxyDraft" type="text" maxlength="256" :disabled="saving || quota.running"
          placeholder="http://127.0.0.1:7890" @input="proxyDirty = true" /></label>
        <small>{{ t('quota.proxyHelp') }}</small>
        <button class="secondary-button compact" type="submit" :disabled="saving || quota.running || !proxyDirty">{{ t('common.save') }}</button>
      </form>
      <p v-if="quota.activeSource === 'relay'" class="quota-relay-note">{{ t('quota.relayUnknown') }}</p>
      <p v-if="error" class="quota-status stale" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ChevronDownOutline, RefreshOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t, translateError } from '../i18n.js'
import QuietSelect from './QuietSelect.vue'

const props = defineProps({ collapsed: Boolean })
const bridge = desktopApi()?.codexAccount
const quota = shallowRef({ mode: 'auto', status: 'idle', buckets: [], activeSource: 'account' })
const modeOptions = computed(() => ['auto', 'account', 'relay'].map(value => ({ value, label: t(`quota.mode.${value}`), disabled: value === 'relay' && !quota.value.relayAvailable })))
const open = ref(false)
const saving = ref(false)
const error = ref('')
const pending = ref(false)
const now = ref(Date.now())
const loading = computed(() => pending.value || quota.value.status === 'loading')
const mainBucket = computed(() => quota.value.buckets.find(bucket => bucket.id === 'codex') || quota.value.buckets[0])
const windows = computed(() => mainBucket.value?.windows || [])
const extraBuckets = computed(() => quota.value.buckets.filter(bucket => bucket !== mainBucket.value))
const sourceLabel = computed(() => t(quota.value.activeSource === 'relay' ? 'quota.source.relay' : 'quota.source.account'))
const planLabel = computed(() => quota.value.plan.charAt(0).toUpperCase() + quota.value.plan.slice(1))
const percent = value => Math.floor(value)
function windowLabel(window) {
  if (window.minutes === 300) return t('quota.fiveHours')
  if (window.minutes === 10080) return t('quota.week')
  if (!window.minutes) return t('quota.period')
  return window.minutes % 60 === 0 ? t('quota.hours', { count: window.minutes / 60 }) : t('quota.minutes', { count: window.minutes })
}
function resetLabel(at) {
  if (!at) return t('quota.resetUnknown')
  if (at <= now.value) return t('quota.waitingReset')
  const date = new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(at)
  return t('quota.resets', { date })
}
const summary = computed(() => {
  if (quota.value.activeSource === 'relay') return t('quota.relayActive')
  if (windows.value.length) return `${quota.value.status === 'stale' ? t('quota.lastRecordShort') + ' · ' : ''}${windows.value.slice(0, 2).map(w => `${windowLabel(w)} ${percent(w.remaining)}%`).join(' · ')}`
  return loading.value ? t('quota.loading') : t('quota.unknown')
})
const statusLabel = computed(() => {
  const q = quota.value
  const time = q.updatedAt ? new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).format(q.updatedAt) : ''
  if (loading.value) return t('quota.loading')
  if (q.error === 'sign-in') return t('quota.signIn')
  if (q.status === 'stale') return t('quota.stale', { time })
  if (q.status === 'error') return t('quota.unavailable')
  return time ? t('quota.updated', { time }) : t('quota.unknown')
})
let disposed = false
let revision = 0
let unsubscribe
let unsubscribeRun
let interval
let clock
const proxyDraft = ref(''), proxyDirty = ref(false)
function apply(value) { if (!disposed && value) { revision++; quota.value = value; if (!proxyDirty.value) proxyDraft.value = value.proxyUrl || '' } }
async function refresh() {
  if (!bridge || pending.value || disposed) return
  pending.value = true; error.value = ''
  try { apply(await bridge.refresh()) } catch { if (!disposed) error.value = t('quota.unavailable') }
  finally { if (!disposed) pending.value = false }
}
async function setMode(mode) {
  saving.value = true; error.value = ''
  try { apply(await bridge.setMode(mode)) } catch (failure) { if (!disposed) error.value = translateError(failure) }
  finally { if (!disposed) saving.value = false }
}
async function selectRelay() {
  saving.value = true; error.value = ''
  try { apply(await bridge.selectRelay()) } catch (failure) { if (!disposed) error.value = translateError(failure) }
  finally { if (!disposed) saving.value = false }
}
async function saveProxy() {
  saving.value = true; error.value = ''
  try { const value = await bridge.setProxy(proxyDraft.value.trim()); proxyDirty.value = false; apply(value); void refresh() }
  catch (failure) { if (!disposed) error.value = translateError(failure) }
  finally { saving.value = false }
}
function toggle() { if (!props.collapsed) { open.value = !open.value; if (open.value) void refresh() } }
function close(event) { if (!event || event.key === 'Escape') open.value = false }
watch(() => props.collapsed, () => { open.value = false })
onMounted(async () => {
  if (!bridge) return
  unsubscribe = bridge.onChanged?.(apply)
  unsubscribeRun = desktopApi()?.localWorkspace?.onRunFinished?.(() => { void refresh() })
  window.addEventListener('keydown', close)
  window.addEventListener('popstate', close)
  const before = revision
  try { const value = await bridge.get(); if (revision === before) apply(value) } catch { /* refresh reports a useful state */ }
  if (disposed) return
  void refresh()
  interval = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh() }, 180000)
  clock = setInterval(() => { if (open.value) now.value = Date.now() }, 60000)
})
onUnmounted(() => {
  disposed = true; unsubscribe?.(); unsubscribeRun?.(); clearInterval(interval); clearInterval(clock)
  window.removeEventListener('keydown', close); window.removeEventListener('popstate', close)
})
</script>

<style scoped>
.codex-quota { margin: 0 4px 8px 32px; min-width: 0; }
.quota-summary { width: 100%; display: flex; align-items: center; gap: 8px; border: 0; border-radius: 8px; padding: 8px; min-height: 40px; color: var(--muted); background: transparent; text-align: left; cursor: pointer; }
.quota-summary:hover { background: var(--surface-hover); color: var(--text); }
.quota-summary:focus-visible, .quota-refresh:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.quota-mini-ring { width: 16px; height: 16px; flex: 0 0 16px; }
.quota-track, .quota-value { fill: none; stroke-width: 3; }
.quota-track { stroke: color-mix(in srgb, var(--muted) 18%, transparent); }
.quota-value { stroke: var(--text-soft); stroke-linecap: round; transform: rotate(-90deg); transform-origin: center; }
.quota-value.secondary { stroke: var(--muted); }
.quota-value.low { stroke: var(--warning); }
.quota-summary-copy { display: grid; gap: 4px; min-width: 0; flex: 1; font-size: var(--text-xs); }
.quota-summary-copy small { font-size: var(--text-xs); line-height: 1.4; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.quota-chevron { width: 12px; height: 12px; flex: 0 0 12px; transition: transform 140ms ease; }
.quota-chevron.expanded { transform: rotate(180deg); }
.quota-details { margin-top: 4px; padding: 12px; border: 0; border-radius: var(--radius); background: var(--surface); overflow-wrap: anywhere; }
.quota-details header, .quota-account, .quota-window > div { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
.quota-details header strong { font-size: 12px; font-weight: 500; }
.quota-refresh { display: grid; place-items: center; padding: 3px; border: 0; border-radius: 5px; background: transparent; color: var(--muted); cursor: pointer; }
.quota-refresh svg { width: 14px; height: 14px; }
.quota-refresh:disabled { opacity: .5; cursor: default; }
.quota-account { margin: 12px 0 4px; font-size: var(--text-xs); color: var(--muted); }
.quota-account b { font-weight: 500; color: var(--text); }
.quota-account > span:last-child { font-size: var(--text-xs); }
.quota-meter { display: flex; gap: 12px; align-items: center; margin: 12px 0; flex-wrap: wrap; }
.quota-large-ring { width: 56px; height: 56px; flex: 0 0 56px; }
.quota-large-ring circle { stroke-width: 6; }
.quota-large-ring text { fill: var(--text); font: 500 16px var(--font-mono); }
.quota-windows { display: grid; gap: 12px; min-width: 0; flex: 1; }
.quota-window > div > span { font-size: var(--text-xs); color: var(--text-soft); }
.quota-window strong { font-size: 20px; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--text); }
.quota-window.low strong { color: var(--warning); }
.quota-window strong small { font-size: var(--text-xs); margin-left: 1px; }
.quota-window > small { display: block; margin-top: 3px; font-size: var(--text-xs); color: var(--muted); line-height: 1.45; }
.quota-empty, .quota-status, .quota-mode-note, .quota-relay-note, .quota-extra { font-size: var(--text-xs); line-height: 1.6; color: var(--muted); margin: 8px 0 0; }
.quota-status.stale { color: var(--warning); }
.quota-mode { display: grid; gap: 8px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); font-size: var(--text-xs); color: var(--text-soft); }
.quota-mode .quiet-select { min-width: 0; width: 100%; min-height: 32px; font: inherit; }
.quota-extra summary { cursor: pointer; }
.quota-proxy { display: grid; gap: 8px; margin-top: 12px; font-size: var(--text-xs); }
.quota-proxy label { display: grid; gap: 6px; }
.quota-proxy input { width: 100%; min-width: 0; box-sizing: border-box; }
.quota-proxy small { color: var(--muted); line-height: 1.5; }
.quota-extra p { margin: 5px 0; }
.codex-quota.compact { margin: 0; display: none; }
@media (prefers-reduced-motion: reduce) { .quota-chevron { transition: none; } .spinning { animation: none; } }
</style>
