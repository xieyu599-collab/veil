<template>
  <section class="deepseek-account-settings" aria-labelledby="deepseek-account-settings-title">
    <div class="deepseek-settings-copy">
      <div>
        <h2 id="deepseek-account-settings-title">{{ t('deepseek.title') }}</h2>
        <p>{{ t('deepseek.settingsHint') }}</p>
      </div>
      <span v-if="state.configured" class="deepseek-configured">{{ t('deepseek.configured') }}</span>
    </div>
    <form v-if="!state.configured" class="deepseek-key-form" @submit.prevent="save">
      <label class="sr-only" for="deepseek-api-key">{{ t('deepseek.apiKey') }}</label>
      <input id="deepseek-api-key" v-model="key" type="password" autocomplete="new-password" spellcheck="false" :placeholder="t('deepseek.keyPlaceholder')" :disabled="busy" />
      <button class="deepseek-save" type="submit" :disabled="busy || key.trim().length < 8">{{ busy ? t('deepseek.saving') : t('deepseek.save') }}</button>
    </form>
    <div v-else class="deepseek-key-actions">
      <span>{{ t('deepseek.keyStored') }}</span>
      <button type="button" class="deepseek-remove" :disabled="busy" @click="remove">{{ t('deepseek.remove') }}</button>
    </div>
    <p v-if="message" class="deepseek-settings-message" role="status">{{ message }}</p>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'

const bridge = desktopApi()?.deepSeekAccount
const state = ref({ configured: false })
const key = ref('')
const busy = ref(false)
const message = ref('')

onMounted(async () => {
  try { state.value = await bridge?.get() || state.value }
  catch { message.value = t('deepseek.unavailable') }
})

async function save() {
  if (!bridge || busy.value) return
  busy.value = true; message.value = ''
  try { state.value = await bridge.saveKey(key.value); key.value = '' }
  catch { message.value = t('deepseek.saveError') }
  finally { busy.value = false }
}

async function remove() {
  if (!bridge || busy.value) return
  busy.value = true; message.value = ''
  try { state.value = await bridge.removeKey() }
  catch { message.value = t('deepseek.removeError') }
  finally { busy.value = false }
}
</script>

<style scoped>
.deepseek-account-settings { display: grid; gap: 12px; padding: 18px 0; border-top: 1px solid var(--border); }
.deepseek-settings-copy, .deepseek-key-actions { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.deepseek-settings-copy { align-items: flex-start; }
.deepseek-account-settings h2 { margin: 0; color: var(--text); font-size: 14px; font-weight: 600; }
.deepseek-account-settings p { margin: 6px 0 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
.deepseek-configured { color: var(--success, #4b9a70); font-size: 12px; white-space: nowrap; }
.deepseek-key-form { display: flex; gap: 8px; max-width: 560px; }
.deepseek-key-form input { min-width: 0; flex: 1; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); font: inherit; }
.deepseek-save, .deepseek-remove { padding: 7px 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; cursor: pointer; }
.deepseek-save { border-color: transparent; background: var(--accent); color: var(--accent-contrast, #fff); }
.deepseek-save:disabled, .deepseek-remove:disabled { opacity: .5; cursor: default; }
.deepseek-key-actions { max-width: 560px; color: var(--muted); font-size: 12px; }
.deepseek-settings-message { color: var(--warning, #b77b30) !important; }
@media (max-width: 620px) { .deepseek-key-form { flex-direction: column; } .deepseek-key-form button { align-self: flex-start; } }
</style>
