<template>
  <section class="codex-desktop-sessions" @keydown.esc.stop="dismiss">
    <div class="session-toolbar">
      <button type="button" class="secondary-button compact" :aria-expanded="expanded" :disabled="pending" @click="openList">
        {{ t(source === 'relay' ? 'codexDesktop.browseLocal' : 'codexDesktop.link') }}
      </button>
      <span v-if="linked" role="status">{{ t(externalRunning ? 'codexDesktop.running' : source === 'relay' ? 'codexDesktop.linkedRelay' : 'codexDesktop.linked') }}</span>
      <span v-else-if="relayContinuation" role="status">{{ t('codexDesktop.relayContinuation') }}</span>
      <button v-if="linked" type="button" class="secondary-button compact" :disabled="pending || busy" @click="refresh">
        {{ t('codexDesktop.refresh') }}
      </button>
      <button v-if="linked && hasEarlier && api?.earlier" type="button" class="secondary-button compact" :disabled="pending || busy || externalRunning" @click="loadEarlier">{{ t('codexDesktop.earlier') }}</button>
    </div>
    <div v-if="quotaExhausted && linked && serviceKey === 'codexDesktop'" class="session-quota" role="status">
      <span>{{ t('codexDesktop.quotaExhausted') }}</span>
      <button v-if="api?.continueWithRelay" type="button" class="secondary-button compact session-continue-relay" :disabled="pending || busy || externalRunning" @click="continueRelay">{{ t('codexDesktop.continueRelay') }}</button>
      <small>{{ t('codexDesktop.continueRelayHint') }}</small>
    </div>
    <div v-if="expanded" class="session-picker">
      <p>{{ t('codexDesktop.hint') }}</p>
      <input ref="pickerSearch" v-model="query" type="search" :placeholder="t('codexDesktop.search')" :aria-label="t('codexDesktop.search')" />
      <label v-if="serviceKey === 'harnessSessions' && api?.setRemoved" class="session-removed-filter">
        <input v-model="showRemoved" type="checkbox" />{{ t('codexDesktop.showRemoved', { count: removedCount }) }}
      </label>
      <section v-if="removeCandidate" ref="removeConfirmation" class="session-remove-confirm" role="alert">
        <p>{{ t('codexDesktop.removeConfirm', { name: removeCandidate.name || t('codexDesktop.untitled') }) }}</p>
        <button type="button" :disabled="pending" @click="cancelRemove">{{ t('codexDesktop.cancelRemove') }}</button>
        <button type="button" :disabled="pending" @click="setRemoved(removeCandidate, true)">{{ t('codexDesktop.remove') }}</button>
      </section>
      <p v-if="loading" role="status">{{ t('codexDesktop.loading') }}</p>
      <ul v-else>
        <template v-if="serviceKey === 'harnessSessions'">
          <li v-for="workspace in nativeWorkspaces" :key="workspace.id" class="session-workspace">
            <h4>{{ workspace.name }}</h4>
            <ul>
              <li v-for="thread in workspace.threads" :key="thread.id" class="session-entry">
                <button class="session-open" type="button" :title="thread.id" :disabled="pending || busy" @click="link(thread)">
                  <strong>{{ thread.name || t('codexDesktop.untitled') }}</strong>
                  <span>{{ thread.workdir }}</span>
                  <time v-if="sessionTime(thread.updatedAt)">{{ sessionTime(thread.updatedAt) }}</time>
                </button>
                <button v-if="api?.setRemoved" class="session-remove-action" type="button" :title="t('codexDesktop.remove')" :aria-label="t('codexDesktop.remove')" :disabled="pending || busy || thread.running" @click="requestRemove(thread, $event.currentTarget)"><TrashOutline /></button>
              </li>
            </ul>
          </li>
          <li v-if="otherThreads.length" class="session-other">
            <details :open="otherSessionsOpen || Boolean(query.trim())" @toggle="otherSessionsOpen = $event.target.open">
              <summary>{{ t('codexDesktop.otherSessions', { count: otherThreads.length }) }}</summary>
              <p>{{ t('codexDesktop.otherSessionsHint') }}</p>
              <ul>
                <li v-for="thread in otherThreads" :key="thread.id" class="session-entry">
                  <button class="session-open" type="button" :title="thread.id" :disabled="pending || busy || thread.removed" @click="link(thread)">
                    <strong>{{ thread.name || t('codexDesktop.untitled') }}</strong>
                    <span>{{ thread.workdir }}</span>
                    <small v-if="thread.archived">{{ t('codexDesktop.archived') }}</small>
                    <small v-if="thread.removed">{{ t('codexDesktop.removed') }}</small>
                    <time v-if="sessionTime(thread.updatedAt)">{{ sessionTime(thread.updatedAt) }}</time>
                  </button>
                  <button v-if="api?.setRemoved" class="session-remove-action" type="button" :title="t(thread.removed ? 'codexDesktop.restore' : 'codexDesktop.remove')" :aria-label="t(thread.removed ? 'codexDesktop.restore' : 'codexDesktop.remove')" :disabled="pending || busy || (!thread.removed && thread.running)" @click="thread.removed ? setRemoved(thread, false) : requestRemove(thread, $event.currentTarget)"><ArrowUndoOutline v-if="thread.removed" /><TrashOutline v-else /></button>
                </li>
              </ul>
            </details>
          </li>
        </template>
        <li v-for="thread in serviceKey === 'harnessSessions' ? [] : filteredThreads" :key="`${thread.runtimeId}:${thread.id}`">
          <button type="button" :title="thread.id" :disabled="pending || busy" @click="link(thread)">
            <strong>{{ thread.name || t('codexDesktop.untitled') }}</strong>
            <span>{{ thread.workdir }} · {{ thread.source === 'relay' ? t('codexDesktop.relaySource') : thread.profile }}</span>
            <time v-if="serviceKey === 'harnessSessions' && sessionTime(thread.updatedAt)">{{ sessionTime(thread.updatedAt) }}</time>
          </button>
        </li>
      </ul>
      <p v-if="!loading && !filteredThreads.length">{{ t('codexDesktop.empty') }}</p>
    </div>
    <p v-if="error" class="session-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUndoOutline, TrashOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t as translate, translateError } from '../i18n.js'

const props = defineProps({ groupId: { type: String, required: true }, busy: Boolean,
  serviceKey: { type: String, default: 'codexDesktop' }, textKey: { type: String, default: 'codexDesktop' } })
const emit = defineEmits(['select-group', 'continue-relay'])
const api = desktopApi()?.[props.serviceKey]
const t = (key, ...args) => translate(key.replace(/^codexDesktop\./, `${props.textKey}.`), ...args)
const expanded = ref(false)
const linked = ref(false)
const externalRunning = ref(false)
const quotaExhausted = ref(false)
const relayContinuation = ref(false)
const source = ref('')
const hasEarlier = ref(false)
const threads = ref([])
const query = ref('')
const loading = ref(false)
const pending = ref(false)
const error = ref('')
const otherSessionsOpen = ref(false)
const showRemoved = ref(false)
const removeCandidate = ref(null)
const removeConfirmation = ref(null)
const pickerSearch = ref(null)
let removeTrigger = null
const removedCount = computed(() => threads.value.filter(thread => thread.removed).length)
let timer
let unsubscribeSource
let disposed = false
const filteredThreads = computed(() => {
  const text = query.value.trim().toLowerCase()
  return threads.value.filter(thread => (showRemoved.value || !thread.removed)
    && `${thread.name} ${thread.workdir} ${thread.workspaceName || ''}`.toLowerCase().includes(text))
})
async function requestRemove(thread, trigger) {
  if (pending.value || props.busy || thread.running) return
  removeCandidate.value = thread
  removeTrigger = trigger
  await nextTick()
  removeConfirmation.value?.querySelector('button')?.focus()
}
function cancelRemove() {
  removeCandidate.value = null
  nextTick(() => removeTrigger?.isConnected && removeTrigger.focus())
}
function dismiss() {
  if (removeCandidate.value) cancelRemove()
  else expanded.value = false
}
async function setRemoved(thread, removed) {
  if (pending.value || props.busy || !api?.setRemoved) return
  pending.value = true; error.value = ''
  try {
    await api.setRemoved(thread.runtimeId, thread.id, removed)
    if (disposed) return
    threads.value = threads.value.map(row => row.id === thread.id && row.runtimeId === thread.runtimeId
      ? { ...row, removed, nativeWorkspace: !removed && Boolean(row.workspaceId) && !row.archived && !row.blank } : row)
    removeCandidate.value = null
    await nextTick()
    pickerSearch.value?.focus()
  } catch (value) { if (!disposed) error.value = translateError(value) }
  finally { pending.value = false }
}
const otherThreads = computed(() => filteredThreads.value.filter(thread => !thread.nativeWorkspace))
const nativeWorkspaces = computed(() => {
  const groups = new Map()
  const rows = filteredThreads.value.filter(thread => thread.nativeWorkspace)
    .slice().sort((a, b) => (a.workspaceOrder || 0) - (b.workspaceOrder || 0) || (a.sessionOrder || 0) - (b.sessionOrder || 0))
  for (const thread of rows) {
    if (!groups.has(thread.workspaceId)) groups.set(thread.workspaceId, { id: thread.workspaceId, name: thread.workspaceName || thread.workdir, threads: [] })
    groups.get(thread.workspaceId).threads.push(thread)
  }
  return [...groups.values()]
})
function sessionTime(value) {
  if (value == null || value === '') return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale.value === 'zh' ? 'zh-CN' : 'en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

async function refresh() {
  if (pending.value || props.busy || !api) return
  pending.value = true
  try {
    const status = await api.refresh(props.groupId)
    if (disposed) return
    linked.value = status.linked
    externalRunning.value = status.running
    quotaExhausted.value = status.quotaExhausted === true
    relayContinuation.value = status.relayContinuation === true
    source.value = status.source || ''
    hasEarlier.value = status.hasEarlier === true
    error.value = ''
  } catch (value) {
    if (!disposed) error.value = translateError(value)
  } finally { pending.value = false }
}
async function loadEarlier() {
  if (pending.value || props.busy || !api?.earlier) return
  pending.value = true; error.value = ''
  try { const status = await api.earlier(props.groupId); if (!disposed) hasEarlier.value = status.hasEarlier === true }
  catch (value) { if (!disposed) error.value = translateError(value) }
  finally { pending.value = false }
}

async function openList() {
  expanded.value = !expanded.value
  if (!expanded.value || !api) return
  loading.value = true
  error.value = ''
  try {
    const result = await api.list()
    if (disposed) return
    threads.value = result
    otherSessionsOpen.value = !result.some(thread => thread.nativeWorkspace)
  }
  catch (value) { error.value = translateError(value) }
  finally { loading.value = false }
}

async function continueRelay() {
  if (pending.value || props.busy || externalRunning.value) return
  pending.value = true
  error.value = ''
  try {
    const result = await api.continueWithRelay(props.groupId)
    if (!disposed) emit('continue-relay', result)
  } catch (value) { if (!disposed) error.value = translateError(value) }
  finally { pending.value = false }
}

async function link(thread) {
  pending.value = true
  error.value = ''
  try {
    const result = await api.link(thread.runtimeId, thread.id)
    if (!disposed) emit('select-group', result.groupId)
  } catch (value) { error.value = translateError(value) }
  finally { pending.value = false }
}

watch(() => props.busy, value => { if (!value) void refresh() })
onMounted(() => {
  void refresh()
  if (props.serviceKey === 'codexDesktop') unsubscribeSource = desktopApi()?.codexAccount?.onChanged?.(value => {
    if (value.mode === lastMode) return
    lastMode = value.mode
    threads.value = []
    if (expanded.value) { expanded.value = false; void openList() }
  })
  timer = setInterval(() => { if (linked.value && !document.hidden) void refresh() }, 15000)
})
let lastMode = ''
onBeforeUnmount(() => { disposed = true; clearInterval(timer); unsubscribeSource?.() })
</script>

<style scoped>
.codex-desktop-sessions { display: flex; flex-direction: column; min-height: 0; max-height: min(520px, 48dvh); overflow: hidden; padding: 8px 28px; border-bottom: 1px solid var(--border-color, #ffffff18); }
.session-toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.session-toolbar span, .session-picker p, .session-picker button span, .session-picker time { color: var(--text-secondary, #9da7ab); font-size: 13px; }
.session-picker { display: flex; flex-direction: column; min-height: 0; padding: 12px 0; }
.session-toolbar, .session-picker > p, .session-picker > input, .session-remove-confirm, .session-removed-filter { flex: 0 0 auto; }
.session-picker input[type="search"] { width: min(100%, 440px); padding: 8px 12px; border: 1px solid var(--border-color, #ffffff20); border-radius: 8px; background: transparent; color: inherit; }
.session-picker ul { list-style: none; padding: 0; }
.session-picker > ul { flex: 1 1 auto; min-height: 0; max-height: 360px; overflow-y: auto; overscroll-behavior: contain; }
.session-removed-filter { display: flex; align-items: center; gap: 6px; margin-top: 8px; color: var(--muted); font-size: 12px; }
.session-removed-filter input { width: auto; }
.session-entry { display: flex; align-items: center; min-width: 0; }
.session-picker .session-entry .session-open { flex: 1; min-width: 0; }
.session-picker .session-remove-action { flex: 0 0 30px; width: 30px; height: 30px; padding: 6px; align-items: center; justify-content: center; color: var(--muted); }
.session-remove-action svg { width: 16px; height: 16px; }
.session-picker strong, .session-picker button span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-remove-confirm { border: 1px solid var(--border); border-radius: 8px; padding: 10px; margin-top: 8px; }
.session-remove-confirm p { margin: 0 0 8px; }
.session-remove-confirm button { margin-right: 12px; background: transparent; color: var(--text); border: 0; cursor: pointer; }
.session-workspace h4 { margin: 12px 10px 4px; font-size: 13px; color: var(--text); }
.session-workspace > ul { padding-left: 14px; }
.session-other summary { padding: 12px 10px; color: var(--muted); cursor: pointer; }
.session-other small { color: var(--muted); font-size: 12px; }
.session-picker li button { display: flex; flex-direction: column; gap: 5px; text-align: left; width: 100%; padding: 10px; border: 0; border-radius: 8px; background: transparent; color: inherit; cursor: pointer; }
.session-picker li button:hover { background: #88888818; }
.session-picker strong, .session-picker button span { max-width: 100%; overflow-wrap: anywhere; }
.session-error { color: var(--danger-color, #f08070); font-size: 13px; }
.session-quota { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding-top: 8px; font-size: 13px; }
.session-quota small { flex-basis: 100%; color: var(--muted); line-height: 1.6; }
</style>
