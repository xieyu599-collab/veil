<template>
  <section class="harness-native-workspace">
    <div ref="host" class="native-host">
      <img v-if="snapshot" class="native-overlay-snapshot" :src="snapshot" alt="" aria-hidden="true" draggable="false" />
      <p v-if="error && !blocked" role="alert">{{ t(`harnessNative.${error}`) }} <button @click="retryManually">{{ t('harnessNative.retry') }}</button></p>
      <p v-else-if="!ready && !blocked && !snapshot" role="status">{{ t(`harnessNative.${stage}`) }}</p>
    </div>
  </section>
</template>
<script setup>
import { ref, watch, nextTick, onBeforeUnmount } from 'vue'
import { t } from '../i18n.js'
const props = defineProps({ blocked: Boolean })
const emit = defineEmits(['occlusion-ready'])
const host = ref(null), error = ref(false)
const snapshot = ref('')
const ready = ref(false)
const api = window.veilDesktop?.harnessSessions
let observer, generation = 0, disposed = false, resizeFrame = 0, lastRect
let pendingMount = Promise.resolve()
const stage = ref('starting')
let retryTimer, statusTimer, retries = 0
function clearTimers() { clearTimeout(retryTimer); clearInterval(statusTimer) }
function retryManually() { retries = 0; clearTimers(); return mountView() }
function rect() { const r = host.value?.getBoundingClientRect(); return r && { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } }
function stopResizing() {
  observer?.disconnect()
  if (resizeFrame) cancelAnimationFrame(resizeFrame)
  resizeFrame = 0
}
function scheduleResize() {
  if (resizeFrame || disposed || props.blocked || !ready.value) return
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0
    if (disposed || props.blocked || !ready.value) return
    const area = rect()
    if (!area || (lastRect && Object.keys(area).every(key => area[key] === lastRect[key]))) return
    lastRect = area
    api.resizeNative(area).catch(() => {})
  })
}
function mountView() { pendingMount = attachView(); return pendingMount }
async function attachView() {
  clearTimers()
  const current = ++generation
  error.value = false
  ready.value = false
  await nextTick()
  const area = rect()
  if (disposed || current !== generation || props.blocked || !area) return
  stage.value = 'starting'
  if (api?.nativeStatus) statusTimer = setInterval(async () => {
    try { const value = await api.nativeStatus(); if (!disposed && current === generation && ['starting','authenticating','loading'].includes(value?.stage)) stage.value = value.stage } catch {}
  }, 1000)
  try {
    const result = await api.showNative(area)
    if (disposed || current !== generation) return
    if (result?.ready !== true) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    ready.value = true
    retries = 0
    snapshot.value = ''
    stopResizing()
    lastRect = area
    observer = new ResizeObserver(scheduleResize)
    observer.observe(host.value)
    scheduleResize()
  } catch (failure) {
    if (!disposed && current === generation) {
      const message = String(failure?.message || '')
      error.value = message.includes('HARNESS_START_MISSING') ? 'missing' : message.includes('HARNESS_START_EXITED') ? 'exited' : message.includes('HARNESS_START_TIMEOUT') ? 'timeout' : message.includes('HARNESS_AUTH_FAILED') ? 'authFailed' : message.includes('HARNESS_LOAD_FAILED') ? 'loadFailed' : 'error'
      if (['timeout','authFailed','loadFailed'].includes(error.value) && retries < 3 && !props.blocked) {
        retries++
        retryTimer = setTimeout(() => { void mountView() }, 5000)
      }
    }
  } finally { if (current === generation) clearInterval(statusTimer) }
}
async function appendQuote(text) {
  await nextTick()
  await pendingMount
  if (disposed || props.blocked || !ready.value || !api?.appendQuote) throw new Error('HARNESS_QUOTE_UNAVAILABLE')
  return api.appendQuote(text)
}
defineExpose({ appendQuote })
watch(() => props.blocked, async blocked => {
  const current = ++generation
  clearTimers()
  emit('occlusion-ready', false)
  stopResizing()
  ready.value = false
  if (blocked) {
    let result
    try { result = await api?.suspendNative?.() }
    catch { /* Older running main processes can still use the narrow hide API. */ }
    if (disposed || current !== generation) return
    if (!result) {
      try { await api?.hideNative() }
      catch { return }
    }
    if (disposed || current !== generation) return
    const value = result?.previewDataUrl
    snapshot.value = typeof value === 'string' && value.startsWith('data:image/png;base64,') && value.length <= 8 * 1024 * 1024 ? value : ''
    await nextTick()
    if (!disposed && current === generation) emit('occlusion-ready', true)
    return
  }
  await nextTick()
  if (disposed || current !== generation) return
  await mountView()
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; generation++; clearTimers(); snapshot.value = ''; stopResizing(); api?.hideNative()?.catch(() => {}) })
</script>
<style scoped>
.harness-native-workspace { display:flex; flex-direction:column; min-width:0; min-height:0 }
.native-host { flex:1; min-width:0; min-height:0; position:relative; background:transparent; color:var(--muted); padding:0 }
.native-host p { padding:20px }
.native-overlay-snapshot { position:absolute; inset:0; width:100%; height:100%; object-fit:fill; pointer-events:none; user-select:none }
</style>
