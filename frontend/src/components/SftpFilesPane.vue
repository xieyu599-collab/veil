<template>
  <section class="sftp-pane" :aria-label="t('sftp.title')" :class="{ 'drop-active': dragging }" @dragover.prevent="dragging = true" @dragleave="leaveDrop" @drop.prevent="dropFiles" @keydown.esc.stop="preview = null; editing = null">
    <header class="sftp-heading"><span>{{ t('sftp.title') }}</span><small>{{ serverLabel }}</small><button v-if="error && session" :disabled="busy || connecting" @click="reconnect">{{ t('terminal.reconnect') }}</button><button :title="t('sftp.refresh')" :aria-label="t('sftp.refresh')" :disabled="busy || !session" @click="load(directory)"><RefreshOutline /></button></header>
    <div v-if="error" class="sftp-error" role="alert">{{ error }}</div>
    <div v-if="!session" class="sftp-connect"><span>{{ connecting ? t('sftp.connecting') : t('sftp.disconnected') }}</span><button v-if="!connecting" @click="connect">{{ t('terminal.reconnect') }}</button></div>
    <template v-else>
      <nav class="sftp-path" :aria-label="t('sftp.path')"><button :disabled="busy || directory === '/'" :title="t('sftp.parent')" :aria-label="t('sftp.parent')" @click="load(parent)"><ArrowUpOutline /></button><button :disabled="busy" :title="t('sftp.home')" :aria-label="t('sftp.home')" @click="load(home)"><HomeOutline /></button><div><button v-for="crumb in crumbs" :key="crumb.path" :title="crumb.path" :disabled="busy" @click="load(crumb.path)">{{ crumb.name }}</button></div></nav>
      <div class="sftp-tools"><button :disabled="busy" @click="act(() => api.upload(session, directory))"><CloudUploadOutline />{{ t('sftp.upload') }}</button><button :disabled="busy" @click="startEdit('mkdir')"><AddOutline />{{ t('sftp.mkdir') }}</button><label><input v-model="hidden" type="checkbox" />{{ t('sftp.hidden') }}</label></div>
      <form v-if="editing" class="sftp-edit" @submit.prevent="saveEdit"><label>{{ t(editing.kind === 'mkdir' ? 'sftp.mkdir' : 'sftp.rename') }}<input ref="nameInput" v-model="editing.name" :disabled="busy" maxlength="255" required /></label><button :disabled="busy">{{ t('common.save') }}</button><button type="button" :disabled="busy" @click="editing = null">{{ t('common.cancel') }}</button></form>
      <div v-if="preview" class="sftp-preview"><header><span>{{ preview.name }}</span><button :aria-label="t('sftp.closePreview')" @click="preview = null"><CloseOutline /></button></header><pre tabindex="0">{{ preview.text }}</pre></div>
      <template v-else>
        <div ref="viewport" class="sftp-list" :aria-busy="busy" @scroll.passive="scrollTop = $event.target.scrollTop">
          <div class="sftp-list-space" :style="{ height: `${visibleRows.length * ROW_HEIGHT}px` }">
            <div v-for="(row, index) in renderedRows" :key="row.name" class="sftp-row" :class="{ selected: selected?.name === row.name }" :style="{ transform: `translateY(${(start + index) * ROW_HEIGHT}px)` }">
              <button class="sftp-entry" :disabled="busy" :title="`${row.name}${row.type === 'link' ? ` · ${t('sftp.symlink')}` : ''}`" @click="selected = row" @dblclick="openRow(row)" @keydown.enter.prevent="openRow(row)"><component :is="row.type === 'directory' ? FolderOutline : row.type === 'link' ? LinkOutline : DocumentTextOutline" /><span>{{ row.name }}</span><small>{{ row.type === 'directory' ? '—' : bytes(row.size) }}</small></button>
            </div>
          </div>
          <p v-if="!visibleRows.length && !busy" class="sftp-empty">{{ t('sftp.empty') }}</p>
        </div>
        <div class="sftp-selection"><span :title="selected?.name">{{ selected?.name || t('sftp.selectHint') }}</span><template v-if="selected"><button :title="t('sftp.preview')" :aria-label="t('sftp.preview')" :disabled="busy || !['file', 'link'].includes(selected.type)" @click="openRow(selected)"><DocumentTextOutline /></button><button :title="t('sftp.download')" :aria-label="t('sftp.download')" :disabled="busy || !['file', 'link'].includes(selected.type)" @click="act(() => api.download(session, fullPath(selected)))"><CloudDownloadOutline /></button><details><summary :aria-label="t('terminal.tools')"><EllipsisHorizontalOutline /></summary><div><button :disabled="busy" @click="startEdit('rename', selected)">{{ t('sftp.rename') }}</button><button :disabled="busy" @click="removeSelected">{{ t('sftp.delete') }}</button></div></details></template></div>
        <footer class="sftp-list-footer"><span>{{ busy ? t('sftp.loading') : t('sftp.count', { loaded: rows.length, total }) }}</span><button v-if="rows.length < total" :disabled="busy" @click="load(directory, true)">{{ t('sftp.more') }}</button></footer>
      </template>
      <details v-if="tasks.length" class="sftp-transfers" :open="activeTasks > 0 || failedTasks > 0"><summary>{{ t('sftp.transfers') }}<span>{{ activeTasks ? t('sftp.activeCount', { count: activeTasks }) : failedTasks ? t('sftp.failedCount', { count: failedTasks }) : t('sftp.done') }}</span></summary><div class="sftp-transfer-list"><article v-for="task in tasks.slice().reverse()" :key="task.id"><header><component :is="task.kind === 'upload' ? CloudUploadOutline : CloudDownloadOutline" /><span :title="task.name">{{ task.name }}</span><button v-if="['running', 'queued'].includes(task.status)" :aria-label="t('common.cancel')" @click="act(() => api.cancel(session, task.id))"><CloseOutline /></button><button v-else-if="['failed', 'cancelled'].includes(task.status)" @click="act(() => api.retry(session, task.id))">{{ t('sftp.retry') }}</button></header><progress :max="task.total || 1" :value="task.status === 'completed' ? task.total || 1 : task.transferred"></progress><p><span>{{ t(`sftp.status.${task.status}`) }}</span><span>{{ bytes(task.transferred) }} / {{ bytes(task.total) }}<template v-if="task.status === 'running'"> · {{ bytes(task.speed) }}/s</template></span></p><p v-if="task.error" class="sftp-error">{{ errorText(task.error) }}</p></article></div></details>
    </template>
    <div v-if="dragging" class="sftp-drop-hint">{{ t('sftp.dropHint') }}</div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AddOutline, ArrowUpOutline, CloudDownloadOutline, CloudUploadOutline, CloseOutline, DocumentTextOutline, EllipsisHorizontalOutline, FolderOutline, HomeOutline, LinkOutline, RefreshOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'

const props = defineProps({ serverId: { type: String, required: true }, serverLabel: { type: String, default: '' } })
const api = desktopApi()?.sftp
const session = ref(''), directory = ref('/'), home = ref('/'), rows = ref([]), total = ref(0), selected = ref(null)
const connecting = ref(false), busy = ref(false), error = ref(''), preview = ref(null), editing = ref(null), hidden = ref(false), dragging = ref(false)
const tasks = ref([]), viewport = ref(null), nameInput = ref(null), scrollTop = ref(0), viewportHeight = ref(360)
const ROW_HEIGHT = 34
let disposed = false, generation = 0, unsubscribe, observer, refreshTimer
const visibleRows = computed(() => hidden.value ? rows.value : rows.value.filter(row => !row.name.startsWith('.')))
const start = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - 5))
const renderedRows = computed(() => visibleRows.value.slice(start.value, start.value + Math.ceil(viewportHeight.value / ROW_HEIGHT) + 10))
const parent = computed(() => directory.value.replace(/\/[^/]+\/?$/, '') || '/')
const crumbs = computed(() => [{ name: '/', path: '/' }, ...directory.value.split('/').filter(Boolean).map((name, index, parts) => ({ name, path: '/' + parts.slice(0, index + 1).join('/') }))])
const activeTasks = computed(() => tasks.value.filter(task => ['running', 'queued'].includes(task.status)).length)
const failedTasks = computed(() => tasks.value.filter(task => task.status === 'failed').length)
function bytes(value) { if (!value) return '0 B'; const unit = Math.min(4, Math.floor(Math.log(value) / Math.log(1024))); return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}` }
const errorKeys = { HOST_KEY: 'hostKey', AUTH: 'auth', NETWORK: 'network', DISCONNECTED: 'network', TIMEOUT: 'network', PERMISSION: 'permission', NOT_FOUND: 'notFound', EXISTS: 'exists', CONFLICT: 'conflict', PREVIEW_LIMIT: 'previewLimit', LIMIT: 'limit', DECLINED: 'declined', LOCAL_READ: 'localRead', LOCAL_WRITE: 'localWrite', OVERWRITE_UNSUPPORTED: 'overwriteUnsupported' }
function errorText(value) { const code = String(value?.message || value || '').match(/SFTP_([A-Z_]+)/)?.[1]; return t(`sftp.error.${errorKeys[code] || 'generic'}`) }
function fullPath(row) { return `${directory.value === '/' ? '' : directory.value}/${row.name}` }
async function connect() {
  if (!api || connecting.value || disposed) return
  const token = ++generation; connecting.value = true; error.value = ''
  try {
    const result = await api.open(props.serverId)
    if (disposed || token !== generation) { void api.close(result.id).catch(() => {}); return }
    session.value = result.id; directory.value = home.value = result.directory
    await load(result.directory)
  } catch (e) { if (!disposed && token === generation) error.value = errorText(e) }
  finally { if (token === generation) connecting.value = false }
}
async function reconnect() {
  if (busy.value || connecting.value) return
  if (session.value) await api.close(session.value).catch(() => {})
  session.value = ''; tasks.value = []; rows.value = []; preview.value = null
  await connect()
}
async function load(target, more = false) {
  if (busy.value || !session.value || disposed) return
  const token = generation; busy.value = true; error.value = ''
  try {
    const result = await api.list(session.value, target, more ? rows.value.length : 0)
    if (disposed || token !== generation) return
    rows.value = more ? [...rows.value, ...result.rows] : result.rows
    total.value = result.total; directory.value = result.directory
    if (!more) { selected.value = null; preview.value = null; editing.value = null; scrollTop.value = 0; if (viewport.value) viewport.value.scrollTop = 0 }
  } catch (e) { if (!disposed && token === generation) error.value = errorText(e) }
  finally { if (token === generation) busy.value = false }
}
async function act(fn, refresh = false) {
  if (busy.value || disposed) return
  const token = generation; busy.value = true; error.value = ''
  try { await fn() } catch (e) { if (!disposed && token === generation) error.value = errorText(e) }
  finally { if (token === generation) busy.value = false }
  if (refresh && !disposed && token === generation && !error.value) await load(directory.value)
}
async function openRow(row) {
  if (row.type === 'directory') return load(fullPath(row))
  if (!['file', 'link'].includes(row.type)) return
  const token = generation
  let target
  await act(async () => { const result = await api.preview(session.value, fullPath(row)); if (!disposed && token === generation) { if (result.directory) target = result.directory; else preview.value = result } })
  if (target && !disposed && token === generation) await load(target)
}
async function startEdit(kind, row) { editing.value = { kind, name: row?.name || '', path: row ? fullPath(row) : '' }; await nextTick(); nameInput.value?.focus(); nameInput.value?.select() }
async function saveEdit() {
  const edit = editing.value
  if (!edit?.name.trim()) return
  await act(() => edit.kind === 'mkdir' ? api.mkdir(session.value, directory.value, edit.name) : api.rename(session.value, edit.path, edit.name), true)
}
async function removeSelected() { if (selected.value) await act(() => api.remove(session.value, fullPath(selected.value)), true) }
async function dropFiles(event) { dragging.value = false; if (!session.value || !event.dataTransfer?.files.length) return; await act(() => api.drop(session.value, directory.value, Array.from(event.dataTransfer.files))) }
function leaveDrop(event) { if (!event.currentTarget.contains(event.relatedTarget)) dragging.value = false }
watch(hidden, () => { scrollTop.value = 0; if (viewport.value) viewport.value.scrollTop = 0 })
watch(viewport, value => { observer?.disconnect(); if (value) observer?.observe(value) })
onMounted(() => {
  observer = new ResizeObserver(entries => { viewportHeight.value = entries[0]?.contentRect.height || 360 })
  unsubscribe = api?.onEvent(event => {
    if (disposed || event.type !== 'transfer' || event.task.sessionId !== session.value) return
    const index = tasks.value.findIndex(task => task.id === event.task.id)
    if (index < 0) tasks.value.push(event.task); else tasks.value[index] = event.task
    if (tasks.value.length > 100) tasks.value = tasks.value.slice(-100)
    if (event.task.status === 'completed' && event.task.kind === 'upload') {
      clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { if (!busy.value && !disposed) void load(directory.value) }, 300)
    }
  })
  void connect()
})
onBeforeUnmount(() => { disposed = true; generation++; clearTimeout(refreshTimer); observer?.disconnect(); unsubscribe?.(); if (session.value) void api.close(session.value).catch(() => {}) })
</script>

<style scoped>
.sftp-pane{position:relative;display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden;color:var(--text-soft);font-size:12px;background:color-mix(in srgb,var(--surface) 85%,transparent)}
button{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:28px;padding:3px 6px;border:0;border-radius:7px;background:transparent;color:inherit;font:inherit;cursor:pointer}button:hover:not(:disabled),summary:hover{background:#ffffff09;color:var(--text)}button:disabled{opacity:.4;cursor:default}button:focus-visible,summary:focus-visible{outline:2px solid #8faabd;outline-offset:-2px}svg{flex-shrink:0;width:15px;height:15px}.sftp-heading{display:flex;align-items:center;gap:8px;padding:9px 10px 5px;font-weight:550}.sftp-heading small{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:11px;font-weight:400}.sftp-path{display:flex;gap:2px;align-items:center;padding:0 7px}.sftp-path>div{display:flex;flex:1;overflow:auto;scrollbar-width:thin;align-items:center;white-space:nowrap}.sftp-path>div button+button:before{content:'/';margin-right:5px;color:var(--muted)}.sftp-tools{display:flex;align-items:center;gap:3px;padding:5px 7px 8px;border-bottom:1px solid #ffffff0b}.sftp-tools label{display:flex;gap:3px;align-items:center;margin-left:auto;color:var(--muted);font-size:10px}.sftp-tools input{accent-color:#8faabd}.sftp-list{flex:1;min-height:90px;overflow:auto;scrollbar-width:thin;overflow-anchor:none}.sftp-list-space{position:relative}.sftp-row{position:absolute;left:0;right:0;height:34px;padding:0 5px}.sftp-entry{width:100%;height:34px;text-align:left;justify-content:flex-start}.sftp-entry>span{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.sftp-entry small{color:var(--muted);font-size:10px}.sftp-row.selected .sftp-entry{background:#8faabd15}.sftp-entry svg{color:#8faabd}.sftp-selection{display:flex;align-items:center;min-height:36px;padding:2px 8px;border-top:1px solid #ffffff0b;gap:3px}.sftp-selection>span{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--muted);font-size:11px}.sftp-selection details{position:relative}.sftp-selection summary{display:flex;align-items:center;justify-content:center;cursor:pointer;padding:6px;border-radius:7px;list-style:none}.sftp-selection details>div{position:absolute;right:0;bottom:32px;display:grid;min-width:100px;padding:5px;z-index:3;border:1px solid var(--border);border-radius:10px;background:var(--surface-raised);box-shadow:0 8px 24px #0003}.sftp-list-footer{display:flex;justify-content:space-between;align-items:center;padding:2px 10px 6px;color:var(--muted);font-size:10px}.sftp-error{padding:6px 10px;color:#dbaa98;overflow-wrap:anywhere;white-space:pre-wrap}.sftp-empty,.sftp-connect{margin:18px 10px;color:var(--muted);text-align:center}.sftp-connect{display:flex;flex-direction:column;gap:12px}.sftp-edit{display:flex;gap:3px;padding:8px;align-items:end}.sftp-edit label{flex:1;min-width:0;color:var(--muted);font-size:10px}.sftp-edit input{display:block;width:100%;min-width:0;margin-top:4px;border:1px solid var(--border);border-radius:7px;background:var(--surface);color:var(--text);padding:5px;font-size:12px}.sftp-preview{display:flex;flex:1;flex-direction:column;min-height:90px;overflow:hidden}.sftp-preview header{display:flex;align-items:center;padding:4px 10px;gap:8px}.sftp-preview header span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sftp-preview pre{flex:1;margin:0;padding:8px 12px;overflow:auto;white-space:pre;font:11px/1.65 'Cascadia Mono',Consolas,monospace;tab-size:2;user-select:text}.sftp-transfers{border-top:1px solid #ffffff0b}.sftp-transfers>summary{display:flex;justify-content:space-between;cursor:pointer;padding:8px 10px;list-style:none}.sftp-transfers>summary span{color:var(--muted);font-size:10px}.sftp-transfer-list{max-height:156px;overflow:auto;scrollbar-width:thin}.sftp-transfer-list article{padding:4px 10px 8px}.sftp-transfer-list header{display:flex;align-items:center;gap:5px}.sftp-transfer-list header span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sftp-transfer-list p{display:flex;justify-content:space-between;gap:4px;margin:3px 0 0;color:var(--muted);font-size:10px}.sftp-transfer-list progress{width:100%;height:3px;display:block;appearance:none;border:0;border-radius:3px;background:#ffffff0a;accent-color:#8faabd}.sftp-transfer-list progress::-webkit-progress-bar{background:#ffffff0a;border-radius:3px}.sftp-transfer-list progress::-webkit-progress-value{background:#8faabd;border-radius:3px}.sftp-drop-hint{position:absolute;inset:3px;z-index:5;display:grid;place-items:center;border:1px dashed #8faabd80;border-radius:12px;background:#171d24e8;color:#c1d1df;pointer-events:none}
</style>
