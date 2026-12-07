<template>
  <Teleport to="body">
    <div class="conversation-folder-backdrop" @click.self="manager.close()" @keydown.esc.stop.prevent="manager.close()">
      <form ref="form" class="conversation-folder-dialog" role="dialog" aria-modal="true" aria-labelledby="folder-dialog-title"
        tabindex="-1" @submit.prevent="manager.submit()" @keydown.tab="trapFocus">
        <h2 id="folder-dialog-title">{{ t(`folders.${manager.dialog.mode}`) }}</h2>
        <p v-if="manager.dialog.mode === 'remove'">{{ t('folders.removeHint', { name: manager.dialog.folder.name }) }}</p>
        <label v-else-if="manager.dialog.mode === 'move'">
          {{ t('folders.destination') }}
          <select v-model="manager.destination" :disabled="manager.pending">
            <option value="">{{ t('folders.unclassified') }}</option>
            <option v-for="folder in manager.foldersFor(manager.dialog.agentKind)" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
          </select>
        </label>
        <label v-else>{{ t('folders.name') }}<input v-model="manager.name" maxlength="60" required :disabled="manager.pending" /></label>
        <p v-if="manager.error" class="error" role="alert">{{ manager.error }}</p>
        <footer>
          <button type="button" class="secondary-button" @click="manager.close()">{{ t('common.cancel') }}</button>
          <button type="submit" :class="manager.dialog.mode === 'remove' ? 'danger-button' : 'primary-button'"
            :disabled="manager.pending || (['create', 'rename'].includes(manager.dialog.mode) && !manager.name.trim())">
            {{ t(manager.dialog.mode === 'remove' ? 'folders.remove' : 'common.save') }}
          </button>
        </footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
const props = defineProps({ manager: { type: Object, required: true }, t: { type: Function, required: true } })
const form = ref(null)
let previousOverflow
function trapFocus(event) {
  const buttons = [...form.value.querySelectorAll('input, select, button')].filter(el => !el.disabled)
  if (!buttons.length) { event.preventDefault(); return }
  const first = buttons[0], last = buttons.at(-1)
  if (event.shiftKey && (document.activeElement === first || !buttons.includes(document.activeElement))) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (document.activeElement === last || !buttons.includes(document.activeElement))) { event.preventDefault(); first.focus() }
}
onMounted(async () => {
  previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'
  await nextTick(); (form.value?.querySelector('input, select, button') || form.value)?.focus()
})
onBeforeUnmount(() => { document.body.style.overflow = previousOverflow })
</script>

<style scoped>
.conversation-folder-backdrop { position: fixed; inset: 0; z-index: 1600; display: grid; place-items: center; padding: 20px; background: #0008; }
.conversation-folder-dialog { width: min(420px, 100%); max-height: calc(100dvh - 40px); overflow: auto; padding: 24px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface); color: var(--text); box-shadow: 0 20px 70px #0005; }
h2 { margin: 0 0 20px; font-size: 18px; } label { display: grid; gap: 8px; font-size: 13px; }
input, select { width: 100%; min-width: 0; padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); }
p { line-height: 1.6; font-size: 13px; overflow-wrap: anywhere; }.error { color: var(--danger); }
footer { display: flex; justify-content: flex-end; gap: 10px; margin-top: 24px; }
</style>
