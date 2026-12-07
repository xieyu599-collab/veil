<template>
  <section class="delivery-panel" @keydown.esc.stop="expanded = false">
    <header class="delivery-toolbar">
      <button class="delivery-toggle" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        <ChevronDownOutline :class="{ expanded }" aria-hidden="true" />{{ t('delivery.title') }}
      </button>
      <QuietSelect v-model="selectedId" :options="taskOptions" :label="t('delivery.select')" :disabled="pending || dirty" @change="$emit('bind', '')" />
      <span class="delivery-binding" role="status">{{ boundTaskId ? t('delivery.bound') : task ? t('delivery.viewing') : '' }}</span>
      <div class="delivery-toolbar-actions">
        <slot name="actions" />
        <button class="delivery-text-button" type="button" :disabled="busy || pending || dirty" @click="startTask">{{ t('delivery.new') }}</button>
      </div>
    </header>
    <div v-if="expanded" class="delivery-content">
      <form v-if="editing" class="delivery-brief" @submit.prevent="saveTask">
        <div class="delivery-section-heading"><strong>{{ t('delivery.new') }}</strong><button class="delivery-text-button" type="button" @click="useExample">{{ t('delivery.sample') }}</button></div>
        <label>{{ t('delivery.name') }}<input v-model="brief.title" required maxlength="120" :disabled="pending" /></label>
        <label>{{ t('delivery.goal') }}<textarea v-model="brief.goal" required maxlength="4000" rows="2" :disabled="pending" /></label>
        <label>{{ t('delivery.output') }}<textarea v-model="brief.output" required maxlength="2000" rows="2" :disabled="pending" /></label>
        <label>{{ t('delivery.kind') }}<QuietSelect v-model="brief.outputKind" :label="t('delivery.kind')" :disabled="pending" :options="outputOptions" /></label>
        <label>{{ t('delivery.criteria') }}<textarea v-model="criteria" required maxlength="6000" rows="3" :disabled="pending" /></label>
        <div class="delivery-actions"><button class="primary-button compact" :disabled="busy || pending">{{ t('common.save') }}</button><small>{{ t('delivery.sendHint') }}</small></div>
      </form>
      <template v-else-if="task">
        <div class="delivery-section-heading"><strong>{{ task.brief.title }}</strong><small>{{ t('delivery.status') }} · {{ version?.acceptedAt ? t('delivery.accepted') : task.revision ? t('delivery.changes') : version ? t('delivery.pending') : t('delivery.none') }}</small></div>
        <p class="delivery-goal">{{ task.brief.goal }}</p>
        <p class="delivery-goal">{{ task.brief.output }}</p>
        <div class="delivery-actions">
          <QuietSelect v-if="task.versions.length" v-model="versionId" :options="versionOptions" :label="t('delivery.version')" :disabled="pending || dirty" />
          <button v-if="!task.attempts.length || task.revision" class="secondary-button compact" type="button" :disabled="busy || pending" @click="$emit('bind', task.id)">{{ t('delivery.bound') }}</button>
          <button v-if="boundTaskId" class="delivery-text-button" type="button" @click="$emit('bind', '')">{{ t('delivery.chat') }}</button>
        </div>
        <template v-if="version">
          <details class="delivery-preview" :open="previewOpen" @toggle="previewOpen = $event.currentTarget.open"><summary>{{ t('delivery.version') }}</summary><template v-if="previewOpen"><MarkdownMessage v-for="response in version.responses" :key="response.messageId" :content="response.content" /></template></details>
          <ul v-if="version.attachments.length" class="delivery-files"><li v-for="file in version.attachments" :key="file.id"><span>{{ file.name }}</span><button class="delivery-text-button" type="button" :disabled="pending || dirty" @click="exportVersion(file.id)">{{ t('delivery.exportFile') }}</button></li></ul>
          <p v-if="task.brief.outputKind === 'files' && !version.attachments.length" class="delivery-notice">{{ t('delivery.missingFile') }}</p>
          <fieldset class="delivery-checks" :disabled="busy || pending || Boolean(version.acceptedAt)">
            <legend>{{ t('delivery.review') }}</legend>
            <label v-for="(criterion, index) in task.brief.criteria" :key="index"><span>{{ criterion }}</span><QuietSelect v-model="checks[index]" :label="criterion" :options="reviewOptions" :disabled="busy || pending || Boolean(version.acceptedAt)" /></label>
            <label>{{ t('delivery.notes') }}<textarea v-model="notes" maxlength="4000" rows="2" /></label>
          </fieldset>
          <div class="delivery-actions">
            <button v-if="!version.acceptedAt" class="secondary-button compact" type="button" :disabled="busy || pending || !dirty" @click="review(false)">{{ t('delivery.saveReview') }}</button>
            <button v-if="!version.acceptedAt" class="primary-button compact" type="button" :disabled="busy || pending || !canAccept" @click="review(true)">{{ t('delivery.accept') }}</button>
            <button class="delivery-text-button" type="button" :disabled="pending || dirty" :title="dirty ? t('delivery.unsavedReview') : undefined" @click="exportVersion()">{{ t('delivery.export') }}</button>
          </div>
          <p v-if="dirty" class="delivery-notice" role="status">{{ t('delivery.unsavedReview') }}</p>
          <form class="delivery-revision" @submit.prevent="requestRevision">
            <label>{{ t('delivery.revision') }}<textarea v-model="revision" required maxlength="4000" rows="2" :disabled="busy || pending" /></label>
            <button class="secondary-button compact" :disabled="busy || pending || !revision.trim() || dirty">{{ t('delivery.requestRevision') }}</button>
          </form>
        </template>
        <p v-else class="delivery-goal">{{ t('delivery.sendHint') }}</p>
      </template>
      <p v-else class="delivery-goal">{{ t('delivery.empty') }}</p>
      <p v-if="error" class="delivery-error" role="alert">{{ error }}</p>
      <p v-if="notice" class="delivery-goal" role="status">{{ notice }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ChevronDownOutline } from '@vicons/ionicons5'
import { desktopApi } from '../desktop.js'
import { locale, t, translateError } from '../i18n.js'
import MarkdownMessage from './MarkdownMessage.vue'
import QuietSelect from './QuietSelect.vue'

const props = defineProps({ groupId: { type: String, required: true }, tasks: { type: Array, default: () => [] }, busy: Boolean, boundTaskId: { type: String, default: '' } })
const emit = defineEmits(['bind'])
const expanded = ref(false)
const editing = ref(false)
const pending = ref(false)
const error = ref('')
const notice = ref('')
const selectedId = ref('')
const versionId = ref('')
const previewOpen = ref(false)
const checks = ref([])
const notes = ref('')
const revision = ref('')
const criteria = ref('')
const brief = reactive({ title: '', goal: '', output: '', outputKind: 'text' })
const reviewStates = ['pending', 'met', 'unmet', 'unknown']
const conversationTasks = computed(() => props.tasks.filter(task => task.groupId === props.groupId))
const taskOptions = computed(() => [{ value: '', label: t('delivery.chat') }, ...conversationTasks.value.map(item => ({ value: item.id, label: item.brief.title }))])
const outputOptions = computed(() => ['text', 'files'].map(value => ({ value, label: t(`delivery.${value}`) })))
const reviewOptions = computed(() => reviewStates.map(value => ({ value, label: t(`delivery.check.${value}`) })))
const versionOptions = computed(() => (task.value?.versions || []).map((item, index) => ({ value: item.id, label: `V${index + 1} · ${t(item.acceptedAt ? 'delivery.accepted' : 'delivery.pending')}` })))
const task = computed(() => conversationTasks.value.find(item => item.id === selectedId.value))
const version = computed(() => task.value?.versions.find(item => item.id === versionId.value))
const dirty = computed(() => Boolean(version.value) && (JSON.stringify(checks.value) !== JSON.stringify(version.value.checks) || notes.value !== version.value.notes))
const canAccept = computed(() => checks.value.length === task.value?.brief.criteria.length && checks.value.every(check => check === 'met') && (task.value?.brief.outputKind !== 'files' || version.value?.attachments.length))

watch(selectedId, id => { editing.value = false; error.value = ''; notice.value = ''; previewOpen.value = false; if (id) expanded.value = true }, { flush: 'sync' })
watch(() => props.boundTaskId, id => { if (id) selectedId.value = id }, { immediate: true })
watch([() => task.value?.id, () => task.value?.versions.length], () => { versionId.value = task.value?.versions.at(-1)?.id || '' }, { immediate: true })
watch([() => version.value?.id, () => JSON.stringify(version.value?.checks), () => version.value?.notes, () => task.value?.revision?.note], () => {
  checks.value = [...(version.value?.checks || [])]
  notes.value = version.value?.notes || ''
  revision.value = task.value?.revision?.note || ''
}, { immediate: true })
watch(versionId, () => { previewOpen.value = false })

function startTask() {
  selectedId.value = ''
  emit('bind', '')
  editing.value = true
  expanded.value = true
  error.value = ''
}
function useExample() {
  Object.assign(brief, { title: t('delivery.sampleTitle'), goal: t('delivery.sampleGoal'), output: t('delivery.sampleOutput'), outputKind: 'text' })
  criteria.value = t('delivery.sampleCriteria')
}
async function action(callback) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  notice.value = ''
  try { await callback(desktopApi().localDelivery) } catch (failure) { error.value = translateError(failure) }
  finally { pending.value = false }
}
async function saveTask() {
  const items = criteria.value.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
  if (!items.length || items.length > 20 || items.some(item => item.length > 300)) { error.value = t('delivery.error.invalid'); return }
  await action(async api => {
    const result = await api.save({ groupId: props.groupId, brief: { ...brief, criteria: items, language: locale.value === 'zh' ? 'zh' : 'en' } })
    selectedId.value = result.taskId
    editing.value = false
    emit('bind', result.taskId)
  })
}
async function review(accept) {
  await action(api => api.review({ taskId: task.value.id, versionId: version.value.id, checks: [...checks.value], notes: notes.value, accept }))
}
async function exportVersion(attachmentId) {
  if (dirty.value) return
  await action(async api => {
    const result = await api.export({ taskId: task.value.id, versionId: version.value.id, ...(attachmentId ? { attachmentId } : {}) })
    if (result.saved) notice.value = t('delivery.exported')
  })
}
async function requestRevision() {
  await action(async api => {
    await api.revise({ taskId: task.value.id, baseVersionId: version.value.id, note: revision.value.trim() })
    emit('bind', task.value.id)
    notice.value = t('delivery.sendHint')
  })
}
</script>
