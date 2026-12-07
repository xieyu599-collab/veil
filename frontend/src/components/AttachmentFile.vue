<template>
  <button ref="trigger" type="button" class="attachment-file" :class="{ 'is-compact': compact }" :title="compact ? t('attachment.previewText') : attachment.name" :aria-label="t('attachment.preview', { name: attachment.name })" @click.stop="show">
    <EyeOutline v-if="compact" /><DocumentOutline v-else /><span v-if="!compact"><strong>{{ attachment.name }}</strong><small>{{ extension }} · {{ sizeLabel }}</small></span>
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="attachment-file-dialog" :aria-label="attachment.name" @cancel.prevent="close" @click="backdropClick" @keydown="trapFocus">
      <header><div><strong>{{ attachment.name }}</strong><small>{{ extension }} · {{ sizeLabel }}</small></div>
        <button type="button" class="icon-button" :aria-label="t('common.close')" @click="close"><CloseOutline /></button></header>
      <p class="attachment-file-status" role="status">{{ t(`attachment.${loading ? 'reading' : result.status || 'unavailable'}`) }}</p>
      <p v-if="result.truncated" class="attachment-file-status">{{ t('attachment.truncated') }}</p>
      <pre v-if="result.text" tabindex="0">{{ result.text }}</pre>
      <footer v-if="api?.open"><button type="button" @click="openOriginal"><OpenOutline />{{ t('attachment.openOriginal') }}</button></footer>
      <p v-if="openError" class="attachment-file-status" role="alert">{{ openError }}</p>
    </dialog>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { CloseOutline, DocumentOutline, EyeOutline, OpenOutline } from '@vicons/ionicons5'
import { t, translateError } from '../i18n.js'
const props = defineProps({ attachment: { type: Object, required: true }, api: { type: Object, default: null }, compact: Boolean })
const trigger = ref(null), dialog = ref(null), loading = ref(false), result = shallowRef({}), openError = ref('')
const extension = computed(() => props.attachment.name?.split('.').pop()?.toUpperCase() || 'FILE')
const sizeLabel = computed(() => {
  const size = Number(props.attachment.size) || 0
  return size < 1024 ? `${size} B` : size < 1048576 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`
})
let request = 0
async function show() {
  const current = ++request
  result.value = {}; loading.value = true; openError.value = ''
  await nextTick()
  dialog.value?.showModal()
  try {
    const value = props.api?.inspect ? await props.api.inspect(props.attachment.id) : { status: 'native', text: '' }
    if (current === request) result.value = value
  } catch { if (current === request) result.value = { status: 'unavailable', text: '' } }
  finally { if (current === request) loading.value = false }
}
function close() { request++; dialog.value?.close(); trigger.value?.focus() }
function backdropClick(event) {
  if (event.target !== dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
}
function trapFocus(event) {
  if (event.key !== 'Tab') return
  const items = [...dialog.value.querySelectorAll('button:not(:disabled), [tabindex="0"]')]
  const first = items[0], last = items.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
async function openOriginal() {
  try { await props.api.open(props.attachment.id) } catch (error) { openError.value = translateError(error) }
}
onBeforeUnmount(() => { request++; if (dialog.value?.open) dialog.value.close() })
</script>

<style scoped>
.attachment-file { display: inline-flex; align-items: center; gap: 10px; width: min(100%, 280px); min-width: 0; padding: 10px 12px; border: 0; border-radius: 14px; color: var(--text); background: var(--surface-hover); text-align: left; cursor: pointer; }
.attachment-file:hover { background: var(--surface-active); }
.attachment-file.is-compact { width: auto; flex: 0 0 auto; padding: 7px; background: transparent; }
.attachment-file.is-compact > svg { width: 16px; height: 16px; }
.attachment-file > svg { width: 23px; height: 23px; flex: 0 0 auto; color: var(--muted); }
.attachment-file > span, .attachment-file-dialog header > div { display: grid; gap: 4px; min-width: 0; }
.attachment-file strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; }
.attachment-file small, .attachment-file-dialog small { font-size: 11px; color: var(--muted); }
.attachment-file-dialog { width: min(760px, calc(100vw - 32px)); max-height: min(80dvh, 820px); padding: 20px; border: 1px solid var(--border); border-radius: 22px; background: var(--surface-raised); color: var(--text); box-shadow: 0 16px 64px rgb(0 0 0 / .22); overflow: auto; overscroll-behavior: contain; }
.attachment-file-dialog::backdrop { background: rgb(0 0 0 / .46); }
.attachment-file-dialog header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.attachment-file-dialog header strong { overflow-wrap: anywhere; font-size: 14px; font-weight: 550; }
.attachment-file-dialog pre { margin: 16px 0; padding: 4px 0; font: 13px/1.8 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
.attachment-file-status { margin: 12px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.attachment-file-dialog footer { display: flex; justify-content: flex-end; margin-top: 16px; }
.attachment-file-dialog footer button { display: inline-flex; align-items: center; gap: 6px; padding: 8px 12px; border: 0; border-radius: 12px; background: var(--surface-hover); color: var(--text); cursor: pointer; }
.attachment-file-dialog footer svg { width: 15px; height: 15px; }
.attachment-file:focus-visible, .attachment-file-dialog button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
:global(body:has(.attachment-file-dialog[open])) { overflow: hidden; }
</style>
