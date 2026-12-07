<template>
  <section ref="workbench" class="ssh-workbench" :aria-label="t('terminal.title')" :style="{ '--files-width': `${fileWidth}%` }">
    <header class="ssh-workbench-header">
      <div class="ssh-server-heading"><slot name="server" :locked="opening || reconnecting"><h3>{{ selectedLabel || t('terminal.title') }}</h3></slot></div>
      <span class="ssh-connection-state" role="status"><i class="ssh-dot" :class="selectedTab?.status || 'idle'"></i>{{ t(selectedTab ? `terminal.${selectedTab.status}` : 'terminal.idle') }}</span>
      <button v-if="sftpAvailable" class="ssh-files-toggle" :aria-expanded="filesVisible" @click="toggleFiles">{{ t(filesVisible ? 'sftp.hide' : 'sftp.show') }}</button>
      <button class="secondary-button compact" :disabled="opening || reconnecting || !serverId" @click="open(serverId)">{{ t('terminal.new') }}</button>
      <button v-if="selectedTab && selectedTab.status !== 'closed'" class="ssh-disconnect" :disabled="opening || reconnecting" @click="close(selectedTab.id)">{{ t('terminal.disconnect') }}</button>
      <slot name="tools"><button class="ssh-dismiss" :aria-label="t('terminal.close')" @click="emit('close')">×</button></slot>
    </header>
    <slot name="panel" />
    <nav v-if="tabs.length" class="ssh-tabs" :aria-label="t('terminal.sessions')">
      <div v-for="tab in tabs" :key="tab.id" class="ssh-tab" :class="{ active: active === tab.id }">
        <button class="ssh-tab-select" @click="activate(tab.id)"><span class="ssh-dot" :class="tab.status"></span>{{ tab.label }}</button>
        <button class="ssh-tab-close" :aria-label="t('terminal.close')" @click="close(tab.id)">×</button>
      </div>
    </nav>
    <div v-if="error" class="ssh-error" role="alert">{{ error }}</div>
    <div class="ssh-workspace-body" :class="{ 'files-visible': filesVisible, resizing }">
    <SftpFilesPane v-for="id in fileServers" v-show="filesVisible && activeServerId === id" :key="id" :server-id="id" :server-label="tabs.find(tab => tab.serverId === id)?.label || serverLabel" />
    <div v-if="filesVisible" class="ssh-splitter" role="separator" tabindex="0" aria-orientation="vertical" :aria-label="t('sftp.resize')" :aria-valuenow="fileWidth" :aria-valuemin="25" :aria-valuemax="65" @pointerdown.prevent="startResize" @keydown.left.prevent="fileWidth = Math.max(25, fileWidth - 2)" @keydown.right.prevent="fileWidth = Math.min(65, fileWidth + 2)"></div>
    <div class="ssh-terminal-stack">
    <div v-if="!tabs.length" class="ssh-empty"><TerminalOutline aria-hidden="true" /><h4>{{ serverLabel || t('terminal.empty') }}</h4><p>{{ t(serverId ? 'terminal.readyHint' : 'terminal.emptyHint') }}</p><button v-if="serverId" class="ssh-open-button" :disabled="opening" @click="open(serverId)">{{ t(opening ? 'terminal.connecting' : 'terminal.connect') }}</button></div>
    <div v-for="tab in tabs" v-show="active === tab.id" :key="`pane-${tab.id}`" class="ssh-session">
      <div v-if="tab.error" class="ssh-error" role="alert">{{ tab.error }}</div>
      <SshTerminalPane :id="tab.id" :active="active === tab.id" @state="setState(tab, $event)" @error="tab.error = $event" />
      <footer><span class="ssh-status-dot" :class="tab.status"></span>{{ t(`terminal.${tab.status}`) }}<button v-if="tab.status === 'closed'" :disabled="opening || reconnecting" @click="reconnect(tab)">{{ t('terminal.reconnect') }}</button><span>{{ t('terminal.inputHint') }}</span></footer>
    </div>
    </div>
    </div>
  </section>
</template>

<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'
import { TerminalOutline } from '@vicons/ionicons5'
import SshTerminalPane from './SshTerminalPane.vue'
const SftpFilesPane = defineAsyncComponent(() => import('./SftpFilesPane.vue'))

const props = defineProps({ serverId: { type: String, required: true }, serverLabel: { type: String, default: '' }, autoConnect: { type: Boolean, default: true } })
const emit = defineEmits(['close', 'select-server'])
const api = desktopApi()?.sshTerminal
const sftpAvailable = Boolean(desktopApi()?.sftp)
const workbench = ref(null), fileWidth = ref(28), filesVisible = ref(false), fileServers = ref([]), resizing = ref(false)
let resizeFrame = 0, resizeX = 0, resizeBounds, resizeTarget
const tabs = ref([]), active = ref(''), error = ref(''), opening = ref(false), reconnecting = ref(false)
let disposed = false
const selectedTab = computed(() => tabs.value.find(tab => tab.id === active.value))
const selectedLabel = computed(() => selectedTab.value?.label || props.serverLabel)
const activeServerId = computed(() => tabs.value.find(tab => tab.id === active.value)?.serverId || props.serverId)
function ensureFiles() { if (filesVisible.value && activeServerId.value && !fileServers.value.includes(activeServerId.value)) fileServers.value.push(activeServerId.value) }
function toggleFiles() { filesVisible.value = !filesVisible.value; ensureFiles() }
watch(activeServerId, ensureFiles)
function moveResize(event) {
  resizeX = event.clientX
  if (resizeFrame) return
  resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; fileWidth.value = Math.max(25, Math.min(65, (resizeX - resizeBounds.left) / resizeBounds.width * 100)) })
}
function endResize() {
  resizing.value = false; cancelAnimationFrame(resizeFrame); resizeFrame = 0
  if (resizeTarget) { resizeTarget.removeEventListener('pointermove', moveResize); resizeTarget.removeEventListener('pointerup', endResize); resizeTarget.removeEventListener('pointercancel', endResize); resizeTarget.removeEventListener('lostpointercapture', endResize); resizeTarget = null }
}
function startResize(event) {
  if (event.button !== 0) return
  resizeBounds = workbench.value.getBoundingClientRect(); resizeTarget = event.currentTarget
  resizeTarget.setPointerCapture(event.pointerId); resizing.value = true
  resizeTarget.addEventListener('pointermove', moveResize); resizeTarget.addEventListener('pointerup', endResize); resizeTarget.addEventListener('pointercancel', endResize); resizeTarget.addEventListener('lostpointercapture', endResize)
}
function terminalError(e) { return t(/SSH_TERMINAL_LIMIT/.test(e?.message || '') ? 'terminal.limit' : 'terminal.error') }
async function open(id) {
  if (!api || opening.value || !id || disposed) return
  opening.value = true
  try {
    const tab = await api.create(id)
    if (disposed) { await api.close(tab.id); return }
    tabs.value.push({ ...tab, status: 'connecting', error: '' })
    active.value = tab.id
    emit('select-server', tab.serverId)
    error.value = ''
    return tab
  } catch (e) { error.value = terminalError(e) }
  finally { opening.value = false }
}
function activate(id) { active.value = id; const tab = tabs.value.find(row => row.id === id); if (tab) emit('select-server', tab.serverId) }
function setState(tab, state) { tab.status = state; if (state === 'active') tab.error = '' }
async function close(id) {
  try {
    await api.close(id)
    const index = tabs.value.findIndex(tab => tab.id === id)
    if (index < 0) return false
    tabs.value.splice(index, 1)
    if (active.value === id) active.value = tabs.value[Math.max(0, index - 1)]?.id || ''
    if (active.value) emit('select-server', tabs.value.find(tab => tab.id === active.value).serverId)
    return true
  } catch (e) { error.value = terminalError(e) }
}
async function reconnect(tab) {
  if (opening.value || reconnecting.value || tab.status !== 'closed') return
  reconnecting.value = true
  try {
    // Release the old session before creating another, including at the tab limit.
    if (await close(tab.id)) await open(tab.serverId)
  } finally { reconnecting.value = false }
}
onMounted(() => { if (props.autoConnect) void open(props.serverId) })
watch(() => props.serverId, (id, previous) => {
  if (!id || id === previous) return
  const existing = tabs.value.find(tab => tab.serverId === id)
  if (existing) active.value = existing.id
  else if (props.autoConnect || tabs.value.length) void open(id)
})
onBeforeUnmount(() => { disposed = true; endResize(); if (api) for (const tab of tabs.value) void api.close(tab.id).catch(() => {}) })
</script>

<style scoped>
.ssh-workbench { display:flex; flex:1; flex-direction:column; height:100%; min-height:0; min-width:0; overflow:hidden; border:1px solid var(--border); border-radius:16px; background:#171717; color:#ddd; container-type:inline-size; }
.ssh-workspace-body { display:flex; flex:1; min-height:0; min-width:0; overflow:hidden; }.ssh-terminal-stack { display:flex; flex:1; flex-direction:column; min-width:0; min-height:0; }.ssh-workspace-body>.sftp-pane { flex:0 0 var(--files-width); }.ssh-splitter { width:7px; flex-shrink:0; cursor:col-resize; touch-action:none; background:linear-gradient(90deg,transparent 3px,#ffffff10 3px,#ffffff10 4px,transparent 4px); }.ssh-splitter:hover,.ssh-splitter:focus-visible { background:#8faabd30; outline:none; }.resizing { user-select:none; cursor:col-resize; }.ssh-files-toggle { border:0; border-radius:8px; padding:6px 9px; background:#8faabd12; color:#bacbd6; font-size:12px; cursor:pointer; }.ssh-files-toggle:hover { background:#8faabd22; }.ssh-files-toggle:focus-visible { outline:2px solid #8faabd; outline-offset:2px; }
@media(max-width:850px) { .ssh-workspace-body.files-visible>.sftp-pane { flex:1; }.ssh-workspace-body.files-visible>.ssh-terminal-stack,.ssh-splitter { display:none; } }
@container(max-width:700px) { .ssh-workspace-body.files-visible>.sftp-pane { flex:1; }.ssh-workspace-body.files-visible>.ssh-terminal-stack,.ssh-splitter { display:none; } }
.ssh-workbench-header { display:flex; flex-shrink:0; align-items:center; gap:10px; min-height:52px; padding:7px 12px; border-bottom:1px solid #ffffff0b; }
.ssh-server-heading { min-width:0; flex:1; }.ssh-workbench-header h3 { margin:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; font-weight:550; }
.ssh-connection-state { display:flex; align-items:center; flex-shrink:0; font-size:11px; color:#999; white-space:nowrap; }.ssh-connection-state .ssh-dot { margin-right:6px; }.ssh-dot.idle { background:#777; }
.ssh-disconnect { border:0; border-radius:8px; background:transparent; color:#999; padding:6px 8px; font:inherit; font-size:12px; cursor:pointer; }.ssh-disconnect:hover { color:#ddd; background:#ffffff09; }.ssh-disconnect:focus-visible { outline:2px solid #8faabd; outline-offset:2px; }.ssh-disconnect:disabled { opacity:.4; }
@container(max-width:600px) { .ssh-workbench-header { gap:5px; padding-inline:8px; }.ssh-connection-state { display:none; }.ssh-workbench-header .secondary-button { padding-inline:7px; font-size:11px; } }
.ssh-dismiss,.ssh-tab-close { border:0; background:transparent; color:#999; cursor:pointer; font-size:18px; }.ssh-tabs { display:flex; gap:4px; min-height:42px; padding:5px 8px 0; overflow:auto; border-bottom:1px solid #ffffff12; }
.ssh-tab { display:flex; align-items:center; flex-shrink:0; border-radius:10px 10px 0 0; color:#999; }.ssh-tab.active { background:#ffffff0d; color:#eee; }.ssh-tab-select { border:0; background:transparent; color:inherit; padding:8px; white-space:nowrap; cursor:pointer; }.ssh-tab-close { padding:3px 8px 3px 0; font-size:15px; }
.ssh-dot,.ssh-status-dot { display:inline-block; width:6px; height:6px; border-radius:50%; background:#bba16d; margin-right:8px; }.ssh-dot.active,.ssh-status-dot.active { background:#8ba88b; }.ssh-dot.closed,.ssh-status-dot.closed { background:#a97d75; }
.ssh-session { display:flex; flex:1; flex-direction:column; min-height:0; padding:10px 0 0 10px; }.ssh-session footer { display:flex; align-items:center; gap:8px; padding:8px 14px 8px 0; color:#888; font-size:11px; }.ssh-session footer span:last-child { margin-left:auto; }.ssh-session footer button { border:0; color:#c1d1df; background:transparent; cursor:pointer; }
.ssh-empty { display:flex; flex:1; min-height:0; flex-direction:column; align-items:center; justify-content:center; gap:10px; padding:20px; text-align:center; color:#888; }.ssh-empty>svg { width:30px; height:30px; margin-bottom:4px; color:#8faabd77; }.ssh-empty h4 { margin:0; color:#bbb; font-size:16px; font-weight:500; }.ssh-empty p { margin:0; font-size:12px; }.ssh-empty .ssh-open-button { margin-top:10px; padding:8px 24px; border:1px solid #8faabd35; border-radius:10px; background:#8faabd14; color:#c1d1df; font-size:13px; cursor:pointer; }.ssh-empty .ssh-open-button:hover { background:#8faabd24; }.ssh-empty .ssh-open-button:focus-visible { outline:2px solid #8faabd; outline-offset:3px; }.ssh-error { padding:8px 14px; color:#dbaa98; background:#ffffff08; }
.ssh-session footer button:disabled { opacity:.45; cursor:default; }
</style>
