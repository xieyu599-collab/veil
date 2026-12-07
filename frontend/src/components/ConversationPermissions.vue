<template>
  <div class="conversation-permissions">
    <ShieldCheckmarkOutline aria-hidden="true" />
    <QuietSelect v-if="group.conversationType === 'direct'" :model-value="mode" :display-label="t('permissions.fileAccess', { mode: modeLabel })"
      :options="options" :label="t('permissions.label')" :disabled="running || saving" @update:model-value="change" />
    <details v-else ref="menu" @keydown.esc.stop.prevent="$event.currentTarget.open = false">
      <summary>{{ modeLabel }} ⌄</summary>
      <div class="permission-panel">
      <label>{{ t('permissions.bulk') }}</label>
      <QuietSelect :model-value="mode" :display-label="modeLabel" :options="options" :label="t('permissions.label')"
        :disabled="running || saving" @update:model-value="change" />
      <small v-if="mode === 'full-access' && kinds.some(kind => !supportsFullAccess(group, kind))">{{ t('permissions.partialFull') }}</small>
      <template v-if="group.conversationType !== 'direct'">
      <div v-for="kind in kinds" :key="kind" class="member-permission">
        <span>{{ agentLabel(kind) }}</span>
        <QuietSelect :model-value="permissionModeFor(group, kind)" :options="memberOptions(kind)" :label="agentLabel(kind)"
          :disabled="running || saving" @update:model-value="changeMember(kind, $event)" />
        <small>{{ lastRequested(kind) }}</small>
        <small v-if="!supportsFullAccess(group, kind)">{{ t('permissions.fullUnsupported') }}</small>
      </div>
      </template>
      </div>
    </details>
    <small v-if="error" role="alert">{{ t('permissions.saveError') }}</small>
    <small v-else-if="sandboxFailed" role="status">{{ t('permissions.sandboxFailed') }}</small>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { ShieldCheckmarkOutline } from '@vicons/ionicons5'
import QuietSelect from './QuietSelect.vue'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'
import { agentLabel } from '../catalog.js'
import { permissionModeFor, supportsFullAccess } from '../../../desktop/src/agents/conversation-permissions.mjs'
const props = defineProps({ group: { type: Object, required: true }, running: Boolean, messages: { type: Array, default: () => [] } })
const saving = ref(false), error = ref(false)
const menu = ref(null)
function dismiss(event) { if (!menu.value?.contains(event.target) && !event.target.closest?.('.quiet-select-menu')) { if(menu.value) menu.value.open = false } }
onMounted(() => document.addEventListener('pointerdown', dismiss))
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismiss))
const codex = computed(() => props.group.conversationType === 'direct' && props.group.directAgentKind === 'codex')
const kinds = computed(() => props.group.agentKinds || [props.group.directAgentKind].filter(Boolean))
const mode = computed(() => { const values = [...new Set(kinds.value.map(kind => permissionModeFor(props.group, kind)))]; return values.length === 1 ? values[0] : 'custom' })
const modeLabel = computed(() => t(mode.value === 'custom' ? 'permissions.custom' : mode.value === 'full-access' ? 'permissions.full' : mode.value === 'workspace-write' ? 'permissions.workspace' : 'permissions.readOnly'))
const baseOptions = () => [
  { value: 'read-only', label: t('permissions.readOnly'), description: t('permissions.readOnlyHint') },
  { value: 'workspace-write', label: t('permissions.workspace'),
    description: t(props.group.harnessSessionId ? 'permissions.nativeHint' : 'permissions.workspaceHint') },
]
const memberOptions = kind => [...baseOptions(), ...(supportsFullAccess(props.group, kind) ? [{ value: 'full-access', label: t('permissions.full'), description: t('permissions.fullHint') }] : [])]
const options = computed(() => [...baseOptions(), ...(kinds.value.some(kind => supportsFullAccess(props.group, kind)) ? [{ value: 'full-access', label: t('permissions.full'), description: t('permissions.fullHint') }] : [])])
function lastRequested(kind) {
  const message = props.messages.filter(row => row.role === 'agent' && row.agentKind === kind).at(-1)
  const event = (message?.liveAgentRun?.events || message?.trace?.steps || message?.trace?.events || []).find(e => e.title === 'permission_requested')
  const label = event ? t(event.summary === 'full-access' ? 'permissions.full' : event.summary === 'workspace-write' ? 'permissions.workspace' : 'permissions.readOnly') : ''
  return event ? (event.summary === permissionModeFor(props.group, kind) ? t('permissions.lastRequested', { mode: label }) : t('permissions.pendingWithLast', { mode: label })) : t('permissions.saved')
}
async function changeMember(kind, value) {
  if (props.running || saving.value || !memberOptions(kind).some(option => option.value === value)) return
  saving.value = true; error.value = false
  try { await desktopApi().localWorkspace.updateGroup(props.group.id, props.group.allowWrite
    ? { agentPermissionModes: { ...props.group.agentPermissionModes, [kind]: value } }
    : { allowWrite: value !== 'read-only', codexFullAccess: false, agentPermissionModes: Object.fromEntries(kinds.value.map(member => [member, member === kind ? value : 'read-only'])) }) }
  catch { error.value = true }
  finally { saving.value = false }
}
const sandboxFailed = computed(() => props.messages.filter(m => m.role === 'agent' && m.groupId === props.group.id).slice(-1)
  .some(m => /helper_sandbox_lock_failed|SetNamedSecurityInfoW/.test(JSON.stringify(m.trace || {}) + (m.content || ''))))
async function change(value) {
  if (props.running || saving.value || !options.value.some(o => o.value === value)) return
  saving.value = true; error.value = false
  try { await desktopApi().localWorkspace.updateGroup(props.group.id, codex.value && !props.group.agentPermissionModes
    ? { allowWrite: value !== 'read-only', codexFullAccess: value === 'full-access' }
    : { allowWrite: value !== 'read-only', codexFullAccess: false, agentPermissionModes: Object.fromEntries(kinds.value.map(kind => [kind,
      value === 'full-access' && !supportsFullAccess(props.group, kind) ? 'workspace-write' : value])) }) }
  catch { error.value = true }
  finally { saving.value = false }
}
</script>

<style scoped>
.conversation-permissions { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--muted); }
.conversation-permissions > svg { width: 17px; height: 17px; flex-shrink: 0; }
.conversation-permissions :deep(.quiet-select) { background: transparent; border-color: transparent; }
.conversation-permissions small { max-width: 300px; font-size: var(--text-xs); color: var(--warning); }
.conversation-permissions details { max-width: 450px; }
.conversation-permissions { position: relative; }
.permission-panel { position: absolute; bottom: calc(100% + 12px); left: 0; width: min(430px, 80vw); max-height: 60vh; overflow: auto; padding: 16px; border: 1px solid var(--border); border-radius: 16px; background: var(--surface, #242424); box-shadow: 0 10px 30px #0005; z-index: 100; }
.conversation-permissions summary { cursor: pointer; font-size: var(--text-xs); }
.member-permission { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 0; }
.member-permission small { color: var(--muted); }
</style>
