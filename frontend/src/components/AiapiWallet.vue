<template>
  <section v-if="bridge" class="aiapi-wallet" :class="{ compact: collapsed }" @keydown.esc.stop="open = false">
    <button class="aiapi-wallet-summary" type="button" :aria-expanded="collapsed ? undefined : open" :aria-label="t('aiapi.title')" :title="summary" @click="activate">
      <WalletOutline aria-hidden="true" />
      <span v-if="!collapsed" class="aiapi-wallet-copy"><strong>{{ t('aiapi.title') }}</strong><small>{{ summary }}</small></span>
      <ChevronDownOutline v-if="!collapsed" class="aiapi-wallet-chevron" :class="{ expanded: open }" aria-hidden="true" />
    </button>
    <div v-if="open && !collapsed" class="aiapi-wallet-details">
      <div v-if="state.account" class="aiapi-wallet-usage aiapi-account-values">
        <p><span>{{ t('aiapi.accountBalance') }}</span><strong>{{ money(state.account.balance, state.account.currency) }}</strong></p>
        <p><span>{{ t('aiapi.accountUsed') }}</span><strong>{{ money(state.account.used, state.account.currency) }}</strong></p>
        <p><span>{{ t('aiapi.accountRequests') }}</span><strong>{{ number(state.account.requests) }}</strong></p>
      </div>
      <p v-else class="aiapi-wallet-status">{{ t('aiapi.accountHint') }}</p>
      <p v-if="state.accountStatus === 'stale'" class="aiapi-wallet-status" role="status">{{ t('aiapi.accountStale') }}</p>
      <div class="aiapi-wallet-actions">
        <button v-if="!state.account || state.accountStatus !== 'ready'" type="button" class="aiapi-wallet-action aiapi-connect-account" :disabled="connecting" @click="connectAccount">{{ t('aiapi.connectAccount') }}</button>
        <button v-else type="button" class="aiapi-wallet-action aiapi-disconnect-account" @click="disconnectAccount">{{ t('aiapi.disconnectAccount') }}</button>
        <button type="button" class="aiapi-wallet-icon-action" :disabled="loading" :title="t('aiapi.refresh')" :aria-label="t('aiapi.refresh')" @click="refresh"><RefreshOutline :class="{ spinning: loading }" /></button>
      </div>
      <details v-if="state.configured" class="aiapi-token-details">
        <summary>{{ t('aiapi.tokenUsage') }}</summary>
        <div v-if="state.tokenMoney" class="aiapi-wallet-usage">
          <p v-if="state.tokenMoney.used !== undefined"><span>{{ t('aiapi.tokenUsed') }}</span><strong>{{ money(state.tokenMoney.used, state.tokenMoney.currency) }}</strong></p>
          <p v-if="state.tokenMoney.remaining !== undefined"><span>{{ t('aiapi.tokenRemaining') }}</span><strong>{{ money(state.tokenMoney.remaining, state.tokenMoney.currency) }}</strong></p>
        </div>
        <p v-else-if="state.usage?.used !== undefined" class="aiapi-wallet-status">{{ t('aiapi.rawTokenUsage', { count: number(state.usage.used) }) }}</p>
        <p v-if="state.usage?.unlimited" class="aiapi-wallet-status">{{ t('aiapi.unlimited') }}</p>
        <p class="aiapi-wallet-status" role="status">{{ statusLabel }}</p>
      </details>
      <button v-if="!state.configured" type="button" class="aiapi-wallet-action aiapi-configure-key" @click="$emit('open-settings')">{{ t('aiapi.configure') }}</button>
      <button type="button" class="aiapi-wallet-action aiapi-open-wallet" @click="openWallet">{{ t('aiapi.openWallet') }}</button>
      <p v-if="accountError" class="aiapi-wallet-status" role="alert">{{ accountError }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronDownOutline, RefreshOutline, WalletOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t } from '../i18n.js'

const emit = defineEmits(['open-settings'])
const props = defineProps({ collapsed: Boolean })
const bridge = desktopApi()?.aiapiWallet
const state = ref({ configured: false, status: 'idle', usage: null })
const open = ref(false)
const pending = ref(false)
const connecting = ref(false)
const accountError = ref('')
let unsubscribe
let disposed = false
let revision = 0
function apply(value) { if (!disposed && value) { state.value = value; revision++ } }
const loading = computed(() => pending.value || state.value.status === 'loading')
const canRefresh = computed(() => state.value.configured || state.value.account || (state.value.accountStatus && state.value.accountStatus !== 'disconnected'))
const number = value => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { maximumFractionDigits: 2 }).format(value)
const money = (value, currency) => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
const summary = computed(() => {
  if (state.value.account) return money(state.value.account.balance, state.value.account.currency)
  return t('aiapi.connectAccount')
})
const statusLabel = computed(() => {
  if (loading.value) return t('aiapi.loading')
  if (state.value.error === 'unauthorized') return t('aiapi.unauthorized')
  if (state.value.status === 'stale') return t('aiapi.stale')
  if (state.value.status === 'error') return t('aiapi.usageUnavailable')
  if (state.value.updatedAt) return t('aiapi.updated', { time: new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).format(state.value.updatedAt) })
  return t('aiapi.usageUnavailable')
})

async function load() {
  if (!bridge) return
  const before = revision
  try { const value = await bridge.get(); if (revision === before) apply(value) }
  catch { state.value = { ...state.value, status: 'error', error: 'unavailable' } }
  if (canRefresh.value) void refresh()
}
async function refresh() {
  if (!bridge || disposed || pending.value || !canRefresh.value) return
  pending.value = true
  try { apply(await bridge.refresh()) }
  catch { state.value = { ...state.value, status: state.value.usage ? 'stale' : 'error', error: 'unavailable' } }
  finally { pending.value = false }
}
async function openWallet() { try { await bridge?.open() } catch { /* external browser is optional */ } }
async function connectAccount() {
  if (connecting.value) return
  connecting.value = true; accountError.value = ''
  try { if (await bridge.connectAccount() !== true) accountError.value = t('aiapi.unavailable') }
  catch { accountError.value = t('aiapi.accountConnectError') }
  finally { connecting.value = false }
}
async function disconnectAccount() {
  accountError.value = ''
  try { apply(await bridge.disconnectAccount()) }
  catch { accountError.value = t('aiapi.unavailable') }
}
function activate() {
  if (props.collapsed) {
    if (state.value.configured) void openWallet()
    else emitSettings()
    return
  }
  open.value = !open.value
  if (open.value) void refresh()
}
function emitSettings() { emit('open-settings') }
let interval
watch(() => props.collapsed, () => { open.value = false })
onMounted(() => { unsubscribe = bridge?.onChanged?.(apply); void load(); interval = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh() }, 180000) })
onUnmounted(() => { disposed = true; clearInterval(interval); unsubscribe?.() })
</script>

<style scoped>
.aiapi-wallet { margin: 0 4px 8px 32px; min-width: 0; }
.aiapi-wallet-summary { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px; min-height: 40px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); text-align: left; cursor: pointer; }
.aiapi-wallet-summary:hover { background: var(--surface-hover); color: var(--text); }
.aiapi-wallet-summary > svg:first-child { width: 16px; height: 16px; flex: 0 0 16px; }
.aiapi-wallet-copy { display: grid; gap: 4px; min-width: 0; flex: 1; }
.aiapi-wallet-copy strong { color: var(--text-soft); font-size: var(--text-xs); font-weight: 500; }
.aiapi-wallet-copy small { overflow: hidden; color: var(--muted); font-size: var(--text-xs); font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.aiapi-wallet-chevron { width: 12px; height: 12px; transition: transform 140ms ease; }
.aiapi-wallet-chevron.expanded { transform: rotate(180deg); }
.aiapi-wallet-details { margin-top: 4px; padding: 12px; border: 0; border-radius: var(--radius); background: var(--surface); overflow-wrap: anywhere; }
.aiapi-wallet-usage { display: grid; gap: 8px; }
.aiapi-wallet-usage p { display: flex; justify-content: space-between; gap: 8px; margin: 0; color: var(--muted); font-size: var(--text-xs); }
.aiapi-wallet-usage strong { color: var(--text); font-variant-numeric: tabular-nums; font-weight: 500; }
.aiapi-wallet-status, .aiapi-wallet-empty p { margin: 8px 0 0; color: var(--muted); font-size: var(--text-xs); line-height: 1.5; }
.aiapi-token-details { margin: 12px 0; padding-block: 10px; border-block: 1px solid var(--border); }
.aiapi-token-details > summary { color: var(--muted); font-size: var(--text-xs); cursor: pointer; }
.aiapi-token-details .aiapi-wallet-usage { margin-top: 10px; }
.aiapi-account-values p:first-child strong { font-size: 18px; }
.aiapi-open-wallet { margin-top: 10px; }
.aiapi-wallet-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 12px; }
.aiapi-wallet-icon-action, .aiapi-wallet-action { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 4px 8px; border: 0; border-radius: 8px; background: var(--surface-raised); color: var(--text-soft); font: inherit; font-size: var(--text-xs); cursor: pointer; }
.aiapi-wallet-icon-action svg { width: 14px; height: 14px; }
.aiapi-wallet-icon-action:disabled { opacity: .5; cursor: default; }
.aiapi-wallet.compact { margin: 0; display: grid; place-items: center; }
.aiapi-wallet.compact .aiapi-wallet-summary { justify-content: center; width: 34px; height: 34px; padding: 0; }
@media (prefers-reduced-motion: reduce) { .aiapi-wallet-chevron { transition: none; } }
</style>
