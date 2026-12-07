<template>
  <section v-if="api" class="mobile-access-settings" :aria-label="t('mobileAccess.title')" :aria-busy="busy">
    <div class="mobile-access-heading">
      <div class="mobile-access-heading-copy">
        <h2>{{ t('mobileAccess.title') }}</h2>
        <p>{{ t('mobileAccess.hint') }}</p>
      </div>
      <button class="mobile-access-toggle" type="button" role="switch" :aria-checked="status.enabled"
        :aria-label="t('mobileAccess.title')" :disabled="busy || !loaded" @click="toggle">
        <span class="mobile-access-state">{{ t(status.enabled ? 'mobileAccess.on' : 'mobileAccess.off') }}</span>
        <span class="mobile-switch-track" aria-hidden="true"><span /></span>
      </button>
    </div>

    <div class="mobile-access-summary">
      <PhonePortraitOutline class="mobile-access-icon" aria-hidden="true" />
      <div>
        <strong>{{ t('mobileAccess.allConversations') }}</strong>
        <p>{{ t('mobileAccess.automatic') }}</p>
      </div>
      <button class="mobile-pair-button" type="button" :disabled="busy || !loaded" @click="pair">
        {{ t(code ? 'mobileAccess.regenerate' : 'mobileAccess.pair') }}
      </button>
    </div>

    <div v-if="code && remaining > 0" class="mobile-pair-code" role="status">
      <p>{{ t('mobileAccess.codeHint') }}</p>
      <strong :aria-label="code">{{ code.slice(0, 4) }} {{ code.slice(4) }}</strong>
      <span>{{ t('mobileAccess.expires', { seconds: remaining }) }}</span>
    </div>
    <p v-if="error" class="mobile-access-error" role="alert">{{ t('mobileAccess.error') }}</p>

    <div v-if="status.devices.length" class="mobile-devices">
      <h3>{{ t('mobileAccess.devices') }}</h3>
      <ul>
        <li v-for="device in status.devices" :key="device.id">
          <PhonePortraitOutline class="mobile-device-icon" aria-hidden="true" />
          <div class="mobile-device-copy">
            <span>{{ device.name }}</span>
            <small class="mobile-device-presence" :class="{ online: device.online }">
              <span aria-hidden="true" />{{ device.online ? t('mobileAccess.online') : t('mobileAccess.offline', { time: lastSeen(device.lastSeenAt) }) }}
            </small>
            <small v-if="device.accessMode !== 'all'">{{ t('mobileAccess.legacyDevice') }}</small>
          </div>
          <button class="mobile-device-revoke" type="button" :disabled="busy" @click="revoke(device.id)">{{ t('mobileAccess.revoke') }}</button>
        </li>
      </ul>
    </div>

    <details class="mobile-connection-details" @keydown.esc.stop="$event.currentTarget.open = false">
      <summary>{{ t('mobileAccess.details') }}<ChevronDownOutline aria-hidden="true" /></summary>
      <p>{{ t('mobileAccess.permissions') }}</p>
      <p>{{ t('mobileAccess.connectionHint') }}</p>
      <p v-if="status.enabled">{{ t('mobileAccess.listening', { port: status.port }) }}</p>
    </details>
  </section>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { PhonePortraitOutline, ChevronDownOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'
const api = desktopApi()?.mobileAccess
const status = ref({ enabled: false, accessMode: 'all', devices: [], groupIds: [] })
const busy = ref(false), loaded = ref(false), error = ref(false), code = ref(''), expiresAt = ref(0), now = ref(Date.now())
const remaining = computed(() => Math.max(0, Math.ceil((expiresAt.value - now.value) / 1000)))
let pollTimer, codeTimer, checking = false, disposed = false, revision = 0
function lastSeen(value) {
  if (!Number.isFinite(value) || value <= 0) return t('mobileAccess.neverSeen')
  const seconds = Math.max(0, Math.floor((now.value - value) / 1000))
  if (seconds < 60) return t('mobileAccess.secondsAgo', { seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('mobileAccess.minutesAgo', { minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('mobileAccess.hoursAgo', { hours })
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(value)
}
function clearCode() { code.value = ''; expiresAt.value = 0; clearInterval(codeTimer) }
function applyStatus(latest) {
  status.value = latest; loaded.value = true
  if (!latest.enabled || !latest.pairingExpiresAt) clearCode()
}
async function refreshDevices() {
  if (!api || busy.value || checking || document.hidden || disposed) return
  const current = revision
  checking = true
  try {
    const latest = await api.status()
    if (!disposed && !busy.value && current === revision) { now.value = Date.now(); applyStatus(latest) }
  } catch { /* Explicit actions report errors; polling stays quiet. */ }
  finally { checking = false }
}
async function perform(action) {
  if (busy.value || disposed) return
  revision++; busy.value = true; error.value = false
  try { await action() }
  catch { if (!disposed) { clearCode(); error.value = true } }
  finally { if (!disposed) busy.value = false }
}
async function toggle() {
  await perform(async () => {
    clearCode()
    // Switching off a legacy installation must never expand its old scope.
    const input = status.value.enabled
      ? { enabled: false, accessMode: status.value.accessMode || 'selected', groupIds: [...(status.value.groupIds || [])] }
      : { enabled: true, accessMode: 'all', groupIds: [] }
    const latest = await api.configure(input)
    if (!disposed) applyStatus(latest)
  })
}
async function pair() {
  await perform(async () => {
    clearCode()
    if (!status.value.enabled || status.value.accessMode !== 'all') {
      const latest = await api.configure({ enabled: true, accessMode: 'all', groupIds: [] })
      if (disposed) return
      applyStatus(latest)
    }
    const result = await api.beginPairing()
    if (disposed) return
    code.value = result.code; expiresAt.value = result.expiresAt; now.value = Date.now()
    codeTimer = setInterval(() => { now.value = Date.now(); if (!remaining.value) clearCode() }, 1000)
  })
}
async function revoke(id) {
  await perform(async () => { const latest = await api.revoke(id); if (!disposed) applyStatus(latest) })
}
function foreground() { if (!document.hidden) { now.value = Date.now(); if (!remaining.value) clearCode(); void refreshDevices() } }
onMounted(() => {
  if (api) void perform(async () => { const latest = await api.status(); if (!disposed) applyStatus(latest) })
  pollTimer = setInterval(() => { void refreshDevices() }, 5000)
  document.addEventListener('visibilitychange', foreground)
})
onUnmounted(() => { disposed = true; revision++; clearInterval(pollTimer); clearCode(); document.removeEventListener('visibilitychange', foreground) })
</script>

<style scoped>
.mobile-access-settings { margin-top: 28px; padding: 26px 0 4px; border-top: 1px solid var(--border); }
.mobile-access-heading { display: flex; align-items: center; justify-content: space-between; gap: 20px; }
.mobile-access-heading-copy { min-width: 0; }
.mobile-access-settings h2 { margin: 0; font-size: 18px; line-height: 1.4; font-weight: 600; }
.mobile-access-settings p { margin: 5px 0 0; color: var(--muted); font-size: 13px; line-height: 1.65; }
.mobile-access-settings button { font: inherit; cursor: pointer; }
.mobile-access-settings button:disabled { opacity: .5; cursor: default; }
.mobile-access-settings button:focus-visible,.mobile-connection-details summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.mobile-access-toggle { display: inline-flex; align-items: center; gap: 9px; flex-shrink: 0; min-height: 44px; padding: 0; border: 0; background: transparent; color: var(--muted); }
.mobile-access-state { font-size: 12px; white-space: nowrap; }
.mobile-switch-track { display: flex; align-items: center; width: 36px; height: 22px; padding: 3px; border-radius: 99px; background: var(--surface-active); }
.mobile-switch-track > span { width: 16px; height: 16px; border-radius: 50%; background: var(--muted); transition: transform 140ms ease; }
.mobile-access-toggle[aria-checked="true"] .mobile-switch-track { background: color-mix(in srgb, var(--accent) 26%, var(--surface-active)); }
.mobile-access-toggle[aria-checked="true"] .mobile-switch-track > span { transform: translateX(14px); background: var(--accent); }
.mobile-access-summary { display: flex; align-items: center; gap: 14px; padding: 24px 0 18px; }
.mobile-access-icon { width: 24px; height: 24px; flex: none; color: var(--muted); }
.mobile-access-summary > div { flex: 1; min-width: 0; }
.mobile-access-summary strong { font-size: 14px; font-weight: 500; }
.mobile-access-summary p { margin-top: 2px; font-size: 12px; }
.mobile-pair-button { min-height: 40px; padding: 8px 17px; flex-shrink: 0; border: 0; border-radius: 99px; background: color-mix(in srgb, var(--accent) 15%, var(--surface)); color: var(--text); font-size: 13px!important; }
.mobile-pair-button:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 24%, var(--surface)); }
.mobile-pair-code { display: flex; flex-direction: column; align-items: center; gap: 8px; margin: 0 0 20px; padding: 16px 12px 22px; border-radius: 18px; background: color-mix(in srgb, var(--surface) 60%, transparent); }
.mobile-pair-code strong { color: var(--text); font-size: clamp(28px, 3vw, 36px); font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: .14em; white-space: nowrap; }
.mobile-pair-code > span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.mobile-access-settings .mobile-access-error { color: var(--danger, #d16d61); margin-bottom: 14px; }
.mobile-devices { padding: 16px 0 6px; border-top: 1px solid var(--border); }
.mobile-devices h3 { color: var(--muted); font-size: 12px; font-weight: 400; margin: 0 0 6px; }
.mobile-devices ul { list-style: none; padding: 0; margin: 0; }
.mobile-devices li { display: flex; align-items: center; gap: 12px; padding: 8px 0; }
.mobile-device-icon { width: 18px; height: 18px; color: var(--muted); flex: none; }
.mobile-device-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 3px; font-size: 13px; overflow-wrap: anywhere; }
.mobile-device-copy small { color: var(--muted); font-size: 12px; }
.mobile-device-copy .mobile-device-presence { display: flex; align-items: center; gap: 6px; }
.mobile-device-presence > span { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--muted); }
.mobile-device-presence.online > span { background: var(--success, #5baf83); }
.mobile-device-revoke { border: 0; background: transparent; color: var(--muted); min-height: 40px; padding: 6px 4px 6px 12px; font-size: 12px!important; flex-shrink: 0; }
.mobile-device-revoke:hover:not(:disabled) { color: var(--text); }
.mobile-connection-details { margin-top: 10px; }
.mobile-connection-details summary { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; color: var(--muted); font-size: 12px; cursor: pointer; list-style: none; }
.mobile-connection-details summary::-webkit-details-marker { display: none; }
.mobile-connection-details summary svg { width: 13px; height: 13px; }
.mobile-connection-details[open] summary svg { transform: rotate(180deg); }
.mobile-connection-details p { font-size: 12px; max-width: 66ch; }
@media(max-width:520px) { .mobile-access-summary { flex-wrap: wrap; gap: 12px; }.mobile-pair-button { margin-left: 36px; }.mobile-access-state { display: none; } }
@media(prefers-reduced-motion:reduce) { .mobile-switch-track > span { transition: none; } }
</style>
