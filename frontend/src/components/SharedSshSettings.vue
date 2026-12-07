<template>
  <section v-if="api" class="shared-ssh-settings" @keydown.esc="dismiss">
    <SshTerminalWindow
      v-if="selectedServer"
      class="shared-ssh-terminal"
      :server-id="selectedServer.id"
      :server-label="selectedServer.label"
      :auto-connect="false"
      @select-server="selectedServerId = $event"
    >
      <template #server="{ locked }">
        <details ref="picker" class="ssh-server-picker">
          <summary :title="`${selectedServer.username}@${selectedServer.host}:${selectedServer.port}`"><ServerOutline /><strong>{{ selectedServer.label }}</strong><ChevronDownOutline /></summary>
          <div class="ssh-server-menu" :aria-label="t('terminal.chooseServer')">
            <button v-for="server in servers" :key="server.id" :disabled="locked || busy" :aria-pressed="selectedServerId === server.id" @click="selectServer(server.id)"><span><strong>{{ server.label }}</strong><small>{{ server.username }}@{{ server.host }}:{{ server.port }}</small></span><CheckmarkOutline v-if="selectedServerId === server.id" /></button>
          </div>
        </details>
      </template>
      <template #tools>
        <button class="ssh-manage-toggle" :aria-label="t('terminal.manage')" :title="t('terminal.manage')" :aria-expanded="managementOpen" @click="managementOpen = !managementOpen"><EllipsisHorizontalOutline /></button>
      </template>
      <template #panel>
        <section v-if="managementOpen" class="ssh-management" :aria-label="t('terminal.manage')">
          <header class="ssh-management-header"><div><strong>{{ t('terminal.manage') }}</strong><span>{{ selectedServer.username }}@{{ selectedServer.host }}:{{ selectedServer.port }}</span></div><button :disabled="busy" @click="edit(selectedServer)">{{ t('sharedSsh.edit') }}</button><button :disabled="busy" @click="add">{{ t('sharedSsh.add') }}</button><button :aria-label="t('terminal.closeManagement')" @click="managementOpen = false"><CloseOutline /></button></header>
          <p class="ssh-access-hint">{{ t(selectedServer.enabled ? 'sharedSsh.sharedStatus' : 'sharedSsh.unsharedStatus') }} · {{ t('sharedSsh.readOnly') }}</p>
          <p v-if="selectedServer.lastCheck" class="ssh-check-time">{{ t(selectedServer.lastCheck.ok ? 'sharedSsh.connected' : 'sharedSsh.failed') }} · {{ checkedTime(selectedServer.lastCheck.checkedAt) }}</p>
          <div class="shared-ssh-buttons ssh-query-actions"><button v-for="action in actions" :key="action" :disabled="busy" @click="query(selectedServer.id, action)">{{ t(`sharedSsh.action.${action}`) }}</button></div>
          <SshServerForm v-if="showForm" />
          <p v-if="error" class="ssh-settings-error" role="alert">{{ error }}</p>
          <details v-if="result?.serverId === selectedServer.id" class="shared-ssh-result" open><summary>{{ t(result.ok ? 'sharedSsh.success' : 'sharedSsh.failed') }} · {{ result.durationMs }} ms</summary><pre>{{ result.output }}</pre></details>
        </section>
      </template>
    </SshTerminalWindow>
    <section v-else class="ssh-no-servers">
      <TerminalOutline aria-hidden="true" /><h2>{{ t('terminal.empty') }}</h2><p>{{ busy ? t('sftp.loading') : t('terminal.addHint') }}</p>
      <button v-if="!showForm" class="ssh-add-first" :disabled="busy" @click="add">{{ t('sharedSsh.add') }}</button>
      <SshServerForm v-if="showForm" />
      <p v-if="error" class="ssh-settings-error" role="alert">{{ error }}</p>
    </section>
  </section>
</template>

<script setup>
import { computed, defineComponent, h, onMounted, onBeforeUnmount, reactive, ref } from 'vue'
import { CheckmarkOutline, ChevronDownOutline, CloseOutline, EllipsisHorizontalOutline, ServerOutline, TerminalOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t } from '../i18n.js'
import SshTerminalWindow from './SshTerminalWindow.vue'
const api = desktopApi()?.sharedSsh
const defaults = () => ({ label: '', host: '', username: 'ubuntu', port: 22, keyName: 'id_ed25519', enabled: true })
const form = reactive(defaults()), servers = ref([]), busy = ref(false), error = ref(''), result = ref(null)
const showForm = ref(false), managementOpen = ref(false), picker = ref(null), selectedServerId = ref('')
const selectedServer = computed(() => servers.value.find(server => server.id === selectedServerId.value) || servers.value[0] || null)
const actions = ['identity', 'status', 'logs', 'cron-list']
let disposed = false
function reset() { delete form.id; Object.assign(form, defaults()); showForm.value = false }
function add() { reset(); showForm.value = true; managementOpen.value = true }
function edit(server) { Object.assign(form, Object.fromEntries(['id', 'label', 'host', 'username', 'port', 'keyName', 'enabled'].map(key => [key, server[key]]))); showForm.value = true }
function selectServer(id) { selectedServerId.value = id; if (picker.value) picker.value.open = false; reset(); result.value = null; error.value = '' }
function dismiss() { if (picker.value?.open) picker.value.open = false; else if (showForm.value) reset(); else managementOpen.value = false }
function outsidePicker(event) { if (picker.value?.open && !picker.value.contains(event.target)) picker.value.open = false }
function checkedTime(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(date) }
async function perform(fn) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await fn() } catch { if (!disposed) { error.value = t('sharedSsh.unavailable'); managementOpen.value = true } }
  finally { busy.value = false }
}
async function save() { await perform(async () => { const savedId = form.id; const rows = await api.save({ ...form }); if (!disposed) { servers.value = rows; selectedServerId.value = savedId || rows.at(-1)?.id || ''; reset() } }) }
async function query(id, action) { await perform(async () => { const value = await api.query(id, action); const rows = await api.list(); if (!disposed) { result.value = { ...value, serverId: id }; servers.value = rows } }) }
onMounted(() => { document.addEventListener('pointerdown', outsidePicker); if (api) void perform(async () => { const rows = await api.list(); if (!disposed) { servers.value = rows; selectedServerId.value = rows[0]?.id || '' } }) })
onBeforeUnmount(() => { disposed = true; document.removeEventListener('pointerdown', outsidePicker) })

// One shared inline form for both the empty state and the management panel.
// Render functions keep a single form instance/validation path without an overlay.
const SshServerForm = defineComponent({
  setup() {
    const fields = ['label', 'host', 'username', 'port', 'keyName']
    const labels = { label: 'label', host: 'host', username: 'user', port: 'port', keyName: 'key' }
    return () => h('form', { class: 'shared-ssh-form', onSubmit: event => { event.preventDefault(); void save() } }, [
      ...fields.map(key => h('label', [t(`sharedSsh.${labels[key]}`), h('input', {
        value: form[key], type: key === 'port' ? 'number' : 'text', required: true, disabled: busy.value,
        ...(key === 'port' ? { min: 1, max: 65535 } : { maxlength: key === 'label' ? 100 : key === 'host' ? 45 : 64 }),
        onInput: event => { form[key] = key === 'port' ? Number(event.target.value) : event.target.value },
      }), key === 'keyName' ? h('small', t('sharedSsh.keyHint')) : null])),
      h('label', { class: 'shared-ssh-enabled' }, [h('input', { type: 'checkbox', checked: form.enabled, disabled: busy.value, onChange: event => { form.enabled = event.target.checked } }), t('sharedSsh.shared')]),
      h('div', { class: 'shared-ssh-buttons' }, [h('button', { type: 'submit', disabled: busy.value }, t('common.save')), h('button', { type: 'button', disabled: busy.value, onClick: reset }, t('common.cancel'))]),
    ])
  },
})
</script>

<style scoped>
.shared-ssh-settings { display:flex; flex-direction:column; min-height:0; min-width:0; padding-top:12px; }
.shared-ssh-terminal { flex:1; min-height:0; }
.ssh-server-picker { position:relative; min-width:0; width:fit-content; max-width:100%; }
.ssh-server-picker summary { display:flex; gap:8px; align-items:center; list-style:none; cursor:pointer; padding:6px 8px; margin-left:-4px; border-radius:8px; color:var(--text-soft); }
.ssh-server-picker summary::-webkit-details-marker { display:none; }
.ssh-server-picker summary:hover { background:#ffffff08; }
.ssh-server-picker summary>strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight:550; }
.ssh-server-picker svg { width:15px; height:15px; flex-shrink:0; color:var(--muted); }
.ssh-server-picker summary>svg:last-child { width:12px; }
.ssh-server-menu { position:absolute; z-index:6; top:calc(100% + 5px); left:0; width:300px; max-width:calc(100cqw - 28px); max-height:240px; overflow:auto; padding:5px; border:1px solid var(--border); border-radius:12px; background:var(--surface-raised); box-shadow:0 12px 32px #0004; }
.ssh-server-menu>button { display:flex; align-items:center; width:100%; gap:12px; padding:9px 10px; border:0; border-radius:8px; background:transparent; text-align:left; color:var(--text-soft); cursor:pointer; }
.ssh-server-menu>button:hover,.ssh-server-menu>button[aria-pressed="true"] { background:#8faabd12; }
.ssh-server-menu>button>span { display:flex; flex:1; flex-direction:column; gap:3px; min-width:0; }.ssh-server-menu strong { font-size:12px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }.ssh-server-menu small { color:var(--muted); font-size:10px; }
.ssh-manage-toggle { display:flex; align-items:center; justify-content:center; width:30px; height:30px; flex-shrink:0; border:0; border-radius:8px; background:transparent; color:var(--muted); cursor:pointer; }.ssh-manage-toggle:hover,.ssh-manage-toggle[aria-expanded="true"] { background:#ffffff09; color:var(--text); }.ssh-manage-toggle svg { width:18px; height:18px; }
.ssh-management { flex:0 1 auto; min-height:0; max-height:45%; overflow:auto; padding:12px 16px; border-bottom:1px solid #ffffff0d; background:#ffffff03; color:var(--text-soft); font-size:12px; }
.ssh-management-header { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }.ssh-management-header>div { display:flex; flex:1; flex-wrap:wrap; gap:8px 12px; align-items:center; }.ssh-management-header strong { font-weight:550; }.ssh-management-header span,.ssh-access-hint,.ssh-check-time { color:var(--muted); font-size:11px; }.ssh-access-hint,.ssh-check-time { margin:7px 0; }
.ssh-management button,.ssh-no-servers button { border:0; border-radius:8px; padding:6px 9px; background:#ffffff08; color:var(--text-soft); font:inherit; font-size:12px; cursor:pointer; }.ssh-management button:hover,.ssh-no-servers button:hover { background:#ffffff10; }.ssh-management button:disabled { opacity:.4; cursor:default; }.ssh-management-header button>svg { display:block; width:15px; height:15px; }
button:focus-visible,summary:focus-visible { outline:2px solid #8faabd; outline-offset:2px; }
.shared-ssh-buttons { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }.ssh-query-actions { margin-top:10px; }
.shared-ssh-settings :deep(.shared-ssh-form) { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; width:100%; margin-top:14px; text-align:left; }
.shared-ssh-settings :deep(.shared-ssh-form label) { display:flex; flex-direction:column; gap:5px; min-width:0; color:var(--muted); font-size:11px; }
.shared-ssh-settings :deep(.shared-ssh-form input:not([type="checkbox"])) { width:100%; min-width:0; padding:7px 10px; border-radius:8px; border:1px solid var(--border); background:var(--surface); color:var(--text); }
.shared-ssh-settings :deep(.shared-ssh-form .shared-ssh-enabled) { flex-direction:row; align-items:center; }.shared-ssh-settings :deep(.shared-ssh-form small) { font-size:10px; }
.shared-ssh-settings :deep(.shared-ssh-form .shared-ssh-buttons) { display:flex; gap:6px; grid-column:1/-1; }
.shared-ssh-settings :deep(.shared-ssh-form button) { border:0; border-radius:8px; padding:7px 12px; background:#8faabd16; color:var(--text-soft); cursor:pointer; }.shared-ssh-settings :deep(.shared-ssh-form button:disabled) { opacity:.4; }
.shared-ssh-result { margin-top:12px; }.shared-ssh-result summary { cursor:pointer; color:var(--muted); font-size:11px; }.shared-ssh-result pre { max-height:170px; margin-bottom:0; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font-size:11px; line-height:1.6; }
.ssh-settings-error { color:#dbaa98; margin:8px 0; }
.ssh-no-servers { display:flex; flex:1; min-height:0; flex-direction:column; align-items:center; justify-content:center; padding:20px; overflow:auto; text-align:center; }.ssh-no-servers>svg { width:32px; height:32px; color:#8faabd77; }.ssh-no-servers h2 { margin:16px 0 8px; font-size:18px; font-weight:500; }.ssh-no-servers>p { color:var(--muted); font-size:12px; }.ssh-no-servers .ssh-add-first { margin-top:12px; background:#8faabd16; }.ssh-no-servers :deep(.shared-ssh-form) { max-width:700px; }
@container settings-content (max-width:620px) { .shared-ssh-settings :deep(.shared-ssh-form) { grid-template-columns:repeat(2,minmax(0,1fr)); }.ssh-management { padding-inline:10px; } }
</style>
