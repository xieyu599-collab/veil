<template>
  <section class="aiapi-wallet-settings" aria-labelledby="aiapi-wallet-settings-title">
    <div class="aiapi-wallet-settings-copy">
      <div>
        <h2 id="aiapi-wallet-settings-title">{{ t('aiapi.title') }}</h2>
        <p>{{ t('aiapi.settingsHint') }}</p>
      </div>
      <span v-if="state.configured" class="aiapi-configured">{{ t('aiapi.configured') }}</span>
    </div>
    <form v-if="!state.configured" class="aiapi-key-form" @submit.prevent="save">
      <label class="sr-only" for="aiapi-api-key">{{ t('aiapi.apiKey') }}</label>
      <input id="aiapi-api-key" v-model="key" type="password" autocomplete="new-password" spellcheck="false" :placeholder="t('aiapi.keyPlaceholder')" :disabled="busy" />
      <button class="aiapi-primary" type="submit" :disabled="busy || key.trim().length < 8">{{ busy ? t('aiapi.saving') : t('aiapi.save') }}</button>
    </form>
    <div v-else class="aiapi-key-actions">
      <span>{{ t('aiapi.keyStored') }}</span>
      <button type="button" class="aiapi-remove" :disabled="busy" @click="remove">{{ t('aiapi.remove') }}</button>
    </div>
    <p v-if="message" class="aiapi-settings-message" role="status">{{ message }}</p>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'

const bridge = desktopApi()?.aiapiWallet
const state = ref({ configured: false })
const key = ref('')
const busy = ref(false)
const message = ref('')

onMounted(async () => {
  try { state.value = await bridge?.get() || state.value }
  catch { message.value = t('aiapi.unavailable') }
})

async function save() {
  if (!bridge || busy.value) return
  busy.value = true; message.value = ''
  try { state.value = await bridge.saveKey(key.value); key.value = '' }
  catch { message.value = t('aiapi.saveError') }
  finally { busy.value = false }
}

async function remove() {
  if (!bridge || busy.value) return
  busy.value = true; message.value = ''
  try { state.value = await bridge.removeKey() }
  catch { message.value = t('aiapi.removeError') }
  finally { busy.value = false }
}
</script>

<style scoped>
.aiapi-wallet-settings { display: grid; gap: 12px; padding: 18px 0; border-top: 1px solid var(--border); }
.aiapi-wallet-settings-copy, .aiapi-key-actions { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.aiapi-wallet-settings-copy { align-items: flex-start; }
.aiapi-wallet-settings h2 { margin: 0; color: var(--text); font-size: 14px; font-weight: 600; }
.aiapi-wallet-settings p { margin: 6px 0 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.aiapi-configured { color: var(--success, #4b9a70); font-size: 12px; white-space: nowrap; }
.aiapi-key-form { display: flex; gap: 8px; max-width: 560px; }
.aiapi-key-form input { min-width: 0; flex: 1; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); font: inherit; }
.aiapi-primary, .aiapi-remove { padding: 7px 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
.aiapi-primary { border-color: transparent; background: var(--accent); color: var(--accent-contrast, #fff); }
.aiapi-primary:disabled, .aiapi-remove:disabled { opacity: .5; cursor: default; }
.aiapi-key-actions { max-width: 560px; color: var(--muted); font-size: 12px; }
.aiapi-settings-message { color: var(--warning, #b77b30) !important; }
@media (max-width: 620px) { .aiapi-key-form { flex-direction: column; } .aiapi-key-form button { align-self: flex-start; } }
</style>
