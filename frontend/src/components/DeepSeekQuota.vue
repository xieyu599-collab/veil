<template>
  <section v-if="bridge" class="deepseek-quota" :class="{ compact: collapsed }">
    <button class="deepseek-summary" type="button" :aria-expanded="collapsed ? undefined : open" :aria-label="t('deepseek.title')" :title="summary" @click="toggle">
      <WalletOutline aria-hidden="true" />
      <span v-if="!collapsed" class="deepseek-summary-copy"><strong>{{ t('deepseek.title') }}</strong><small>{{ summary }}</small></span>
      <ChevronDownOutline v-if="!collapsed" class="deepseek-chevron" :class="{ expanded: open }" aria-hidden="true" />
    </button>
    <div v-if="open && !collapsed" class="deepseek-details">
      <header>
        <strong>{{ t('deepseek.balanceTitle') }}</strong>
        <button class="deepseek-refresh" type="button" :disabled="loading" :title="t('deepseek.refresh')" :aria-label="t('deepseek.refresh')" @click="refresh"><RefreshOutline :class="{ spinning: loading }" /></button>
      </header>
      <p v-if="!account.configured" class="deepseek-note">{{ t('deepseek.notConfigured') }}</p>
      <template v-else>
        <div v-if="account.balances.length" class="deepseek-balances">
          <div v-for="balance in account.balances" :key="balance.currency" class="deepseek-balance">
            <strong>{{ money(balance.total, balance.currency) }}</strong>
            <div v-if="balance.granted !== undefined || balance.toppedUp !== undefined" class="deepseek-breakdown">
              <span v-if="balance.toppedUp !== undefined">{{ t('deepseek.toppedUp') }} {{ money(balance.toppedUp, balance.currency) }}</span>
              <span v-if="balance.granted !== undefined">{{ t('deepseek.granted') }} {{ money(balance.granted, balance.currency) }}</span>
            </div>
          </div>
        </div>
        <p v-else class="deepseek-note">{{ t('deepseek.balanceUnavailable') }}</p>
        <p class="deepseek-status" :class="{ stale: account.status === 'stale' || account.status === 'error' }" role="status">{{ statusLabel }}</p>
        <div class="deepseek-actions">
          <button type="button" class="deepseek-open" @click="openUsage">{{ t('deepseek.openUsage') }}</button>
        </div>
      </template>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ChevronDownOutline, RefreshOutline, WalletOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t } from '../i18n.js'

const props = defineProps({ collapsed: Boolean })
const bridge = desktopApi()?.deepSeekAccount
const account = ref({ configured: false, status: 'idle', isAvailable: null, balances: [] })
const open = ref(false)
const pending = ref(false)
const loading = computed(() => pending.value || account.value.status === 'loading')
const money = (value, currency) => new Intl.NumberFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { style: 'currency', currency, minimumFractionDigits: 2 }).format(value)
const summary = computed(() => {
  if (!account.value.configured) return t('deepseek.notConfigured')
  if (account.value.balances.length) return account.value.balances.map(balance => money(balance.total, balance.currency)).join(' · ')
  if (loading.value) return t('deepseek.loading')
  return t('deepseek.balanceUnavailable')
})
const statusLabel = computed(() => {
  if (loading.value) return t('deepseek.loading')
  if (account.value.error === 'unauthorized') return t('deepseek.unauthorized')
  if (account.value.status === 'stale') return t('deepseek.stale')
  if (account.value.status === 'error') return t('deepseek.balanceUnavailable')
  if (account.value.isAvailable === false) return t('deepseek.insufficient')
  if (account.value.updatedAt) return t('deepseek.updated', { time: new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).format(account.value.updatedAt) })
  return t('deepseek.balanceUnavailable')
})

async function refresh() {
  if (!bridge || pending.value || !account.value.configured) return
  pending.value = true
  try { account.value = await bridge.refresh() }
  catch { account.value = { ...account.value, status: account.value.balances.length ? 'stale' : 'error', error: 'unavailable' } }
  finally { pending.value = false }
}
async function load() {
  if (!bridge) return
  try { account.value = await bridge.get() }
  catch { account.value = { ...account.value, status: 'error', error: 'unavailable' } }
  if (account.value.configured) void refresh()
}
function toggle() { if (!props.collapsed) { open.value = !open.value; if (open.value) void refresh() } }
async function openUsage() { try { await bridge?.openUsage() } catch { /* external browser is optional */ } }
let interval
onMounted(() => { void load(); interval = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh() }, 180000) })
onUnmounted(() => clearInterval(interval))
</script>

<style scoped>
.deepseek-quota { margin: 0 4px 8px 32px; min-width: 0; }
.deepseek-summary { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px; min-height: 40px; border: 0; border-radius: 8px; color: var(--muted); background: transparent; text-align: left; cursor: pointer; }
.deepseek-summary:hover { background: var(--surface-hover); color: var(--text); }
.deepseek-summary > svg:first-child { width: 16px; height: 16px; flex: 0 0 16px; }
.deepseek-summary-copy { display: grid; gap: 4px; flex: 1; min-width: 0; font-size: var(--text-xs); }
.deepseek-summary-copy strong { color: var(--text-soft); font-weight: 500; }
.deepseek-summary-copy small { overflow: hidden; color: var(--muted); font-size: var(--text-xs); font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.deepseek-chevron { width: 12px; height: 12px; flex: 0 0 12px; transition: transform 140ms ease; }
.deepseek-chevron.expanded { transform: rotate(180deg); }
.deepseek-details { margin-top: 4px; padding: 12px; border: 0; border-radius: var(--radius); background: var(--surface); overflow-wrap: anywhere; }
.deepseek-details header { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
.deepseek-details header strong { color: var(--text); font-size: 12px; font-weight: 500; }
.deepseek-refresh { display: grid; place-items: center; padding: 3px; border: 0; border-radius: 5px; color: var(--muted); background: transparent; cursor: pointer; }
.deepseek-refresh svg { width: 14px; height: 14px; }
.deepseek-refresh:disabled { opacity: .5; cursor: default; }
.deepseek-balances { display: grid; gap: 12px; margin-top: 12px; }
.deepseek-balance > strong { color: var(--text); font-size: 20px; font-weight: 500; font-variant-numeric: tabular-nums; }
.deepseek-breakdown { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 4px; color: var(--muted); font-size: var(--text-xs); }
.deepseek-note, .deepseek-status { margin: 8px 0 0; color: var(--muted); font-size: var(--text-xs); line-height: 1.6; }
.deepseek-status.stale { color: var(--warning); }
.deepseek-actions { display: flex; justify-content: flex-end; margin-top: 12px; }
.deepseek-open { min-height: 32px; padding: 4px 8px; border: 0; border-radius: 8px; color: var(--text-soft); background: var(--surface-raised); font: inherit; font-size: var(--text-xs); cursor: pointer; }
.deepseek-quota.compact { margin: 0; display: none; }
@media (prefers-reduced-motion: reduce) { .deepseek-chevron { transition: none; } .spinning { animation: none; } }
</style>
