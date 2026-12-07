<template>
  <main class="consultation-window" :class="{ 'has-image-preview': mediaPreview }" :inert="Boolean(mediaPreview)" :data-theme="theme" @keydown.esc="dismiss">
    <header class="consultation-header">
      <img v-if="state.kind" :src="agentLogo(state.kind, theme)" alt="" />
      <div class="consultation-identity"><strong :title="firstQuestion || displayTitle">{{ displayTitle }}</strong><span>{{ state.label || 'Veil' }} · {{ t('consultation.subtitle') }}</span></div>
      <button type="button" class="icon-button consultation-pin" :class="{ selected: state.pinned }" :aria-pressed="Boolean(state.pinned)"
        :title="t(state.pinned ? 'consultation.unpin' : 'consultation.pin')" :aria-label="t(state.pinned ? 'consultation.unpin' : 'consultation.pin')" @click="togglePin"><PinOutline /></button>
      <button type="button" class="icon-button" :title="t('consultation.openMain')" :aria-label="t('consultation.openMain')" @click="openMain"><OpenOutline /></button>
      <button type="button" class="icon-button" :title="t('common.close')" :aria-label="t('common.close')" @click="api?.close()"><CloseOutline /></button>
    </header>
    <nav v-if="!loading" class="consultation-sessions">
      <QuietSelect v-if="sessions.length" model-value="" :options="sessions" :display-label="t('consultation.sessions')" :label="t('consultation.openHistory')" :disabled="openingWindow" @update:model-value="selectSession" />
      <span v-else>{{ t('consultation.sessions') }}</span>
      <button class="consultation-text-button" type="button" :disabled="openingWindow" :title="t('consultation.newWindow')" @click="newSession"><AddOutline />{{ t('consultation.new') }}</button>
    </nav>
    <section ref="messageScroller" class="consultation-messages" :aria-label="t('consultation.subtitle')"
      @scroll.passive="handleMessageScroll" @wheel.passive="pauseMessageFollow" @touchstart.passive="pauseMessageFollow"
      @keydown="pauseMessageFollow" @toggle.capture="pauseForDisclosure" tabindex="0">
      <p v-if="loading" class="consultation-empty" role="status">{{ t('consultation.loading') }}</p>
      <div v-else-if="!rows.length && !busy" class="consultation-empty"><img :src="agentLogo(state.kind, theme)" alt="" /><h1>{{ t('consultation.greeting', { agent: state.label }) }}</h1><p>{{ t('consultation.empty') }}</p></div>
      <article v-for="message in rows" :key="message.id" v-memo="[message, copiedId === message.id, referencedId === message.id, state.canReference, stoppingRun, activeRun?.runId, messageImages(message).map(image => `${attachmentPreviewUrl(image)}:${attachmentPreviewState(image)}`).join('|')]"
        class="consultation-message" :class="message.role" :data-message-id="message.id">
        <div v-if="message.role === 'user'" class="consultation-question-group">
          <div v-if="messageImages(message).length" class="consultation-message-images sent-message-images"
            :class="{ 'multiple-images': messageImages(message).length > 1 }">
            <SentMessageImage v-for="image in messageImages(message)" :key="image.id" v-attachment-preview="image"
              :name="image.name" :src="attachmentPreviewUrl(image)" :state="attachmentPreviewState(image)" @preview="previewImage(image)" />
          </div>
          <div v-if="messageFiles(message).length" class="consultation-message-files">
            <AttachmentFile v-for="file in messageFiles(message)" :key="file.id" :attachment="file" :api="api?.attachments" />
          </div>
          <div v-if="message.content" class="consultation-question"><HistoryMessage :content="message.content" /></div>
        </div>
        <template v-else-if="message.role === 'agent'">
          <ConversationResponseStatus :message="message" inline-process>
            <ConversationWorkstream inline-tools :events="messageWorkstreamEvents(message)" :status="messageTraceStatus(message)"
              :type-label="labels.traceEventTypeLabel" :event-title="labels.traceEventTitle" :status-label="labels.runStatusLabel" />
          </ConversationResponseStatus>
          <div class="message-answer"><MarkdownMessage v-if="workstreamAnswer(message)" :content="workstreamAnswer(message)" /></div>
          <ConversationActivityIndicator :message="message" :waiting-for-input="snapshot.humanGates.some(gate => gate.status === 'pending')"
            :can-stop="Boolean(message.provisional && activeRun)" :stopping="stoppingRun" @stop="stop" />
          <footer v-if="message.content" class="consultation-reply-actions">
            <button class="icon-button" type="button" :title="t(copiedId === message.id ? 'conversation.copied' : 'conversation.copyMessage')" :aria-label="t(copiedId === message.id ? 'conversation.copied' : 'conversation.copyMessage')" @click="copy(message)"><CheckmarkOutline v-if="copiedId === message.id" /><CopyOutline v-else /></button>
            <button v-if="!message.provisional && state.canReference" class="consultation-text-button consultation-reference" type="button" :title="t('consultation.referenceTarget', { name: state.sourceName })" @click="reference(message)"><ArrowUndoOutline />{{ t(referencedId === message.id ? 'consultation.referenced' : 'consultation.reference') }}</button>
          </footer>
        </template>
        <p v-else class="consultation-system">{{ systemText(message) }}</p>
      </article>
      <ConversationActivityIndicator v-if="sending && !snapshot.runningGroupIds.includes(groupId)" preparing />
    </section>
    <button v-if="showScrollToLatest" class="consultation-latest" type="button" :aria-label="t('conversation.jumpToLatest')" @click="scrollToLatest({ force: true })"><ArrowDownOutline /></button>
    <footer class="consultation-composer-area">
      <ConversationFollowups :items="snapshot.queuedMessages || []" :cancel="cancelFollowup" @edit="editFollowup" @error="fail" />
      <button v-if="snapshot.humanGates.some(gate => gate.status === 'pending')" type="button" class="consultation-text-button" @click="openMain">{{ t('consultation.permission') }}<OpenOutline /></button>
      <p v-if="error" class="consultation-error" role="alert">{{ error }}<button type="button" :aria-label="t('common.dismiss')" @click="error = ''"><CloseOutline /></button></p>
      <div v-if="state.context" class="consultation-context">
        <details><summary>{{ t('consultation.context') }}<span>{{ t('consultation.contextHint') }}</span></summary><blockquote>{{ state.context }}</blockquote></details>
        <button class="icon-button" type="button" :aria-label="t('consultation.removeContext')" @click="clearContext"><CloseOutline /></button>
      </div>
      <form class="consultation-composer" :class="{ 'is-dragging': composerDropActive }" @submit.prevent="send"
        @dragenter="handleComposerDragEnter" @dragover="handleComposerDragOver" @dragleave="handleComposerDragLeave" @drop="handleComposerDrop">
        <div v-if="composerAttachments.length" class="consultation-image-strip">
          <div v-for="image in composerAttachments" :key="image.id" class="consultation-image-item" :class="{ 'is-file': !isImage(image) }" v-attachment-preview="isImage(image) ? image : null">
            <button v-if="isImage(image)" type="button" class="consultation-image-thumb" :aria-label="t('attachment.preview', { name: image.name })" @click="previewImage(image)">
              <img v-if="attachmentPreviewUrl(image)" :src="attachmentPreviewUrl(image)" :alt="image.name" decoding="async" /><ImageOutline v-else />
            </button>
            <AttachmentFile v-else :attachment="image" :api="api?.attachments" />
            <button type="button" class="consultation-image-remove" :aria-label="t('composer.removeAttachment')" @click="removeAttachment(image.id)"><CloseOutline /></button>
          </div>
        </div>
        <p v-if="importingAttachment" class="consultation-image-note" role="status">{{ t('consultation.importingFiles') }}</p>
        <p v-else-if="composerAttachments.some(isImage) && !state.imageSupport?.native" class="consultation-image-note">{{ t('consultation.imageFileHint') }}</p>
        <textarea ref="input" v-model="draft" :aria-label="t('consultation.placeholder', { agent: state.label })" :placeholder="t('consultation.placeholder', { agent: state.label })"
          :disabled="composerDisabled" maxlength="32000" rows="2" @keydown="inputKeydown" @paste="handleComposerPaste" />
        <div class="consultation-composer-tools"><span class="consultation-permission"><ShieldCheckmarkOutline />
          <QuietSelect v-if="state.kind === 'workbuddy' && state.canSetPermission && api?.setPermission"
            class="consultation-permission-select" :model-value="state.permissionMode || 'read-only'" :options="permissionOptions"
            :label="t('permissions.label')" :title="t('consultation.workdir', { directory: state.workdir })"
            :disabled="busy || savingPermission || loading" @update:model-value="setPermission" />
          <template v-else>{{ t(permissionLabel) }}</template>
        </span>
          <AgentModelControls v-if="['hermes', 'workbuddy'].includes(state.kind) && groupId" compact :group-id="groupId" :kinds="[state.kind]" :running="busy" />
          <button type="button" class="icon-button consultation-attach" :disabled="composerDisabled || importingAttachment || !composerAttachmentLimit"
            :aria-label="t('consultation.attachFiles')" :title="t('consultation.attachFiles')" @click="pickAttachments"><AttachOutline /></button>
          <button v-if="busy" type="button" class="consultation-send is-stop" :disabled="stoppingRun"
            :aria-label="t(stoppingRun ? 'responseStatus.stopping' : 'consultation.stop')"
            :title="t(stoppingRun ? 'responseStatus.stopping' : 'consultation.stop')" @click="stop"><StopOutline /></button>
          <button type="submit" class="consultation-send" :disabled="!canSend" :aria-label="t(busy ? canSteer ? 'composer.steer' : 'composer.queueMessage' : 'consultation.send')"><ArrowUpOutline /></button>
        </div>
      </form>
      <p v-if="permissionError" class="consultation-permission-error" role="alert">{{ permissionError }}</p>
      <span class="consultation-footer-note">{{ t('consultation.backgroundHint') }}</span>
    </footer>
  </main>
  <AttachmentMediaPreview v-if="mediaPreview" :attachment="mediaPreview.attachment" :source="mediaPreview.source" type="image"
    :close-label="t('common.close')" @close="closeImagePreview" />
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { AddOutline, ArrowDownOutline, ArrowUndoOutline, ArrowUpOutline, AttachOutline, CheckmarkOutline, CloseOutline, CopyOutline, ImageOutline, OpenOutline, PinOutline, ShieldCheckmarkOutline, StopOutline } from '@vicons/ionicons5'
import { agentLogo } from '../catalog.js'
import { desktopApi, emptySnapshot, mergeRunEvent, normalizeSnapshot } from '../desktop.js'
import { copyText } from '../clipboard.js'
import { consultationRows } from '../consultationModel.js'
import { splitHistoryContext } from '../historyContext.js'
import { t, translateError, translateSystemMessage } from '../i18n.js'
import { messageTraceStatus, messageWorkstreamEvents, workstreamAnswer } from '../conversationTimelineModel.js'
import { useAppPreferences } from '../composables/useAppPreferences.js'
import { useConversationViewport } from '../composables/useConversationViewport.js'
import { useConversationTimelineLabels } from '../composables/useConversationTimelineLabels.js'
import { useComposerAttachments } from '../composables/useComposerAttachments.js'
import AttachmentMediaPreview from './AttachmentMediaPreview.vue'
import AttachmentFile from './AttachmentFile.vue'
import SentMessageImage from './SentMessageImage.vue'
import AgentModelControls from './AgentModelControls.vue'
import ConversationResponseStatus from './ConversationResponseStatus.vue'
import ConversationActivityIndicator from './ConversationActivityIndicator.vue'
import ConversationFollowups from './ConversationFollowups.vue'
import ConversationWorkstream from './ConversationWorkstream.vue'
import MarkdownMessage from './MarkdownMessage.vue'
import HistoryMessage from './HistoryMessage.vue'
import QuietSelect from './QuietSelect.vue'

const api = desktopApi()?.consultation
const { theme } = useAppPreferences()
const state = shallowRef({}), snapshot = shallowRef(emptySnapshot())
const loading = ref(true), openingWindow = ref(false), sendingGroupIds = ref(new Set()), error = ref(''), draft = ref(''), input = ref(null)
const copiedId = ref(''), referencedId = ref('')
const groupId = computed(() => state.value.groupId || '')
const permissionLabel = computed(() => ({ 'workspace-write': 'permissions.workspace', 'full-access': 'permissions.full' })[state.value.permissionMode] || 'permissions.readOnly')
const savingPermission = ref(false), permissionError = ref('')
const permissionOptions = computed(() => [
  { value: 'read-only', label: t('permissions.readOnly'), description: t('permissions.readOnlyHint') },
  { value: 'workspace-write', label: t('permissions.workspace'), description: t('consultation.writeHint', { directory: state.value.workdir || '' }) },
])
const conversationTitle = computed(() => state.value.title || snapshot.value.groups.find(group => group.id === groupId.value)?.name)
const displayTitle = computed(() => conversationTitle.value || t('consultation.untitled'))
const firstQuestion = computed(() => splitHistoryContext(snapshot.value.messages.find(message => message.role === 'user' && message.groupId === groupId.value)?.content).text.trim().slice(0, 1600))
watch([displayTitle, () => state.value.label], ([title, agent]) => {
  document.title = [title, agent, 'Veil'].filter(Boolean).join(' · ')
}, { immediate: true })
const rows = computed(() => consultationRows(snapshot.value, groupId.value, state.value.kind))
const sessions = computed(() => snapshot.value.groups.map(group => ({ value: group.id, label: group.name })))
const sending = computed(() => sendingGroupIds.value.has(groupId.value))
const busy = computed(() => sending.value || snapshot.value.runningGroupIds.includes(groupId.value))
const composerDisabled = computed(() => loading.value || !groupId.value)
const activeRun = computed(() => snapshot.value.runs.find(run => run.groupId === groupId.value))
const stoppingRunIds = ref(new Set())
const stoppingRun = computed(() => stoppingRunIds.value.has(activeRun.value?.runId))
watch(() => snapshot.value.runs, runs => {
  const activeIds = new Set(runs.map(run => run.runId))
  stoppingRunIds.value = new Set([...stoppingRunIds.value].filter(id => activeIds.has(id)))
})
const accepting = ref(false)
const canSteer = computed(() => state.value.kind === 'codex' && !composerAttachments.value.length
  && typeof api?.steer === 'function' && activeRun.value?.agentRuns?.some(agent => agent.kind === 'codex'
    && ['running', 'waiting', 'in_progress'].includes(agent.status)
    && agent.events?.some(event => event.id === 'interaction' && event.title === 'steering_ready')))
const composerContextVersion = ref(0)
const attachmentsApi = computed(() => {
  const id = groupId.value, images = api?.attachments
  return images ? { importAttachment: image => images.importAttachment(id, image), pickAttachments: () => images.pickAttachments(id),
    preview: imagePreview, discard: images.discard } : null
})
async function imagePreview(id) {
  const value = await api.attachments.preview(id)
  if (value.previewDataUrl || !['image/gif', 'image/webp'].includes(value.mimeType)) return value
  const full = await api.attachments.source(id)
  const image = new Image()
  try {
    image.src = full.source
    await image.decode()
    const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    return { ...value, previewDataUrl: canvas.toDataURL('image/png') }
  } finally { image.src = '' }
}
const { composerAttachments, composerAttachmentLimit, composerAttachmentSupported, importingAttachment, composerDropActive,
  handleComposerPaste, handleComposerDragEnter, handleComposerDragOver, handleComposerDragLeave, handleComposerDrop,
  pickAttachments, removeAttachment, safeAttachmentPayload, attachmentPreviewState, attachmentPreviewUrl, vAttachmentPreview } = useComposerAttachments({
  activeGroup: computed(() => ({ id: groupId.value })), attachmentsApi, composerDisabled, composerContextVersion,
  composerTargetKinds: computed(() => state.value.kind ? [state.value.kind] : []),
  mergedCatalog: computed(() => [{ kind: state.value.kind, imageLimit: state.value.imageSupport?.limit || 0, attachmentTypes: state.value.attachmentTypes || [] }]),
  notify: message => { error.value = message }, showError: fail, t,
})
const canSend = computed(() => !composerDisabled.value && !savingPermission.value && !accepting.value && (!busy.value || Boolean(activeRun.value)) && !importingAttachment.value && composerAttachmentSupported.value
  && snapshot.value.agents.some(agent => agent.kind === state.value.kind && agent.available)
  && Boolean(draft.value.trim() || composerAttachments.value.length))
const mediaPreview = shallowRef(null)
let previewRequest = 0
function messageImages(message) { return (message.attachments || []).filter(image => /^image\//.test(image.mimeType)) }
function isImage(file) { return /^image\//.test(file.mimeType) }
function messageFiles(message) { return (message.attachments || []).filter(file => !isImage(file)) }
async function previewImage(attachment) {
  const request = ++previewRequest, id = groupId.value
  try {
    const value = await api.attachments.source(attachment.id)
    if (!disposed && request === previewRequest && id === groupId.value) mediaPreview.value = { attachment, source: value.source }
  } catch (exception) { if (!disposed && request === previewRequest) fail(exception) }
}
function closeImagePreview() { previewRequest++; mediaPreview.value = null }
const labels = useConversationTimelineLabels({ t })
const { messageScroller, handleMessageScroll, pauseMessageFollow, scrollToLatest, showScrollToLatest } = useConversationViewport({
  activeMessages: rows, selectedGroupId: groupId,
  liveOutputSignature: computed(() => rows.value.at(-1)?.content || ''),
})
let unsubscriptions = [], buffer = [], frame = null, revision = 0, copyTimer, referenceTimer, disposed = false, readyFrame = null
function fail(exception) { error.value = translateError(exception) }
function apply(value) {
  flush()
  revision += 1
  state.value = value
  snapshot.value = normalizeSnapshot(value.snapshot)
  loading.value = false
}
function flush() {
  if (frame !== null) cancelAnimationFrame(frame)
  frame = null
  if (!buffer.length) return
  let next = snapshot.value
  for (const event of buffer) next = mergeRunEvent(next, event)
  buffer = []
  snapshot.value = next
}
function receive(event) {
  if (event.groupId !== groupId.value) return
  if (event.type === 'answer_delta') {
    buffer.push(event)
    if (buffer.length >= 128) flush()
    else if (frame === null) frame = requestAnimationFrame(flush)
  } else { flush(); snapshot.value = mergeRunEvent(snapshot.value, event) }
}
function systemText(message) { return translateSystemMessage(message) }
function pauseForDisclosure(event) { if (event.target.open) pauseMessageFollow() }
function dismiss(event) {
  if (mediaPreview.value) { event.preventDefault(); closeImagePreview(); return }
  if (event.defaultPrevented || event.target.closest('details, .quiet-select-menu')) return
  void api?.close()
}
function inputKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault(); void send()
  }
}
async function send() {
  if (!canSend.value) return
  const text = draft.value, sentGroup = groupId.value, images = composerAttachments.value.map(safeAttachmentPayload)
  const run = activeRun.value, queue = busy.value && !canSteer.value, steer = busy.value && canSteer.value
  accepting.value = true
  sendingGroupIds.value = new Set([...sendingGroupIds.value, sentGroup]); error.value = ''
  draft.value = ''
  composerAttachments.value = []
  void scrollToLatest({ force: true })
  try {
    const request = { text, includeContext: Boolean(state.value.context), ...(images.length ? { attachments: images } : {}) }
    if (steer) await api.steer(run.runId, text)
    else if (queue) await api.enqueue({ ...request, runId: run.runId })
    else { accepting.value = false; await api.send(request) }
  } catch (exception) {
    if (groupId.value === sentGroup) {
      draft.value = [text, draft.value].filter(Boolean).join('\n\n')
      const ids = new Set(composerAttachments.value.map(image => image.id))
      composerAttachments.value = [...images.filter(image => !ids.has(image.id)), ...composerAttachments.value]
      fail(exception)
    }
    else { try { if (!localStorage.getItem(`veil-consult-draft-${sentGroup}`)) saveDraft(sentGroup, text) } catch { /* Keep the current session intact. */ } }
  } finally {
    if (queue || steer) accepting.value = false
    sendingGroupIds.value = new Set([...sendingGroupIds.value].filter(id => id !== sentGroup))
    input.value?.focus()
  }
}
async function cancelFollowup(id, edit) { return api.cancelFollowup(id, edit) }
function editFollowup(value) {
  if (value.groupId && value.groupId !== groupId.value) {
    let previous = ''
    try { previous = localStorage.getItem(`veil-consult-draft-${value.groupId}`) || '' } catch { /* Keep the recovered text. */ }
    saveDraft(value.groupId, [value.text, previous].filter(Boolean).join('\n\n'))
    return
  }
  draft.value = [value.text, draft.value].filter(Boolean).join('\n\n')
  const ids = new Set(composerAttachments.value.map(image => image.id))
  composerAttachments.value = [...value.attachments.filter(image => !ids.has(image.id)), ...composerAttachments.value]
  input.value?.focus()
}
async function setPermission(mode) {
  if (busy.value || savingPermission.value || loading.value || !state.value.canSetPermission
    || !['read-only', 'workspace-write'].includes(mode) || mode === state.value.permissionMode) return
  const id = groupId.value, beforeRevision = revision
  savingPermission.value = true; permissionError.value = ''
  try {
    const result = await api.setPermission({ groupId: id, mode })
    if (!disposed && id === groupId.value && revision === beforeRevision && result.groupId === id) {
      state.value = { ...state.value, permissionMode: result.permissionMode }
    }
  } catch {
    if (!disposed && id === groupId.value) permissionError.value = t('permissions.saveError')
  } finally { savingPermission.value = false }
}
async function selectSession(id) {
  if (openingWindow.value) return
  openingWindow.value = true
  try { await api.selectSession(id) } catch (exception) { fail(exception) }
  finally { openingWindow.value = false }
}
async function newSession() {
  if (openingWindow.value) return
  openingWindow.value = true
  try { await api.newSession() } catch (exception) { fail(exception) }
  finally { openingWindow.value = false }
}
async function togglePin() { try { state.value = { ...state.value, pinned: await api.pin(!state.value.pinned) } } catch (exception) { fail(exception) } }
async function stop() {
  const runId = activeRun.value?.runId
  if (!runId || stoppingRunIds.value.has(runId)) return
  stoppingRunIds.value = new Set([...stoppingRunIds.value, runId])
  const clear = () => { stoppingRunIds.value = new Set([...stoppingRunIds.value].filter(id => id !== runId)) }
  try { if (await api.stop() === false) clear() } catch (exception) { clear(); fail(exception) }
}
async function openMain() { try { await api.openMain() } catch (exception) { fail(exception) } }
async function clearContext() { try { await api.clearContext() } catch (exception) { fail(exception) } }
async function reference(message) {
  try { await api.reference(message.id); referencedId.value = message.id; clearTimeout(referenceTimer); referenceTimer = setTimeout(() => { referencedId.value = '' }, 1800) }
  catch (exception) { fail(exception) }
}
async function copy(message) {
  try { await copyText(workstreamAnswer(message)); copiedId.value = message.id; clearTimeout(copyTimer); copyTimer = setTimeout(() => { copiedId.value = '' }, 1500) }
  catch { clearTimeout(copyTimer); copiedId.value = ''; error.value = t('conversation.copyFailed') }
}
function saveDraft(id, value) { if (id) { try { localStorage.setItem(`veil-consult-draft-${id}`, value) } catch { /* Retain the live draft if storage is full. */ } } }
watch(groupId, (id, old) => {
  composerContextVersion.value++
  composerAttachments.value = [...(state.value.draftAttachments || [])]
  closeImagePreview()
  saveDraft(old, draft.value)
  try { draft.value = localStorage.getItem(`veil-consult-draft-${id}`) || '' } catch { draft.value = '' }
  error.value = ''
  permissionError.value = ''
}, { flush: 'sync' })
watch(draft, value => saveDraft(groupId.value, value))
onMounted(async () => {
  if (!api) { error.value = t('app.desktopRequired'); loading.value = false; return }
  unsubscriptions = [api.onChanged(apply), api.onRunEvent(receive)]
  const initialRevision = revision
  try {
    const value = await api.get()
    if (disposed) return
    if (revision === initialRevision) apply(value)
    await nextTick()
    readyFrame = requestAnimationFrame(() => {
      readyFrame = null
      if (!disposed) {
        void api.ready?.().catch(exception => {
          // A running older main process can open the newly built renderer
          // while a user's task is still active. Keep that window usable.
          if (!String(exception?.message).includes("No handler registered for 'consultation:ready'")) fail(exception)
        })
        input.value?.focus()
      }
    })
  }
  catch (exception) { loading.value = false; fail(exception) }
})
onBeforeUnmount(() => {
  disposed = true
  closeImagePreview()
  if (readyFrame !== null) cancelAnimationFrame(readyFrame)
  saveDraft(groupId.value, draft.value)
  unsubscriptions.forEach(unsubscribe => unsubscribe?.())
  if (frame !== null) cancelAnimationFrame(frame)
  clearTimeout(copyTimer); clearTimeout(referenceTimer)
})
</script>
