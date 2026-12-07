<template>
  <section class="agent-home home-dashboard home-welcome" :data-home-mode="homeMode">
    <header class="home-dashboard-header home-welcome-header">
      <h1 class="home-signature" aria-label="Yu">Yu<span aria-hidden="true">.</span></h1>
      <p class="home-welcome-question">{{ t('home.welcomeQuestion') }}</p>
      <div v-if="!discovering" class="home-workspace-state" :class="{ attention: homeNeedsAttention, discovering }" role="status">
        <RefreshOutline v-if="discovering" class="spinning" />
        <WarningOutline v-else-if="homeNeedsAttention" />
        <CheckmarkCircleOutline v-else />
        <span>{{ homeWorkspaceSummary }}</span>
      </div>
    </header>

    <div class="home-task-area">
      <section v-if="awaitingDecisionGates.length" class="home-attention" :aria-label="t('home.attentionTitle')">
        <button v-for="gate in awaitingDecisionGates" :key="gate.gateId" class="home-attention-item" type="button" @click="$emit('select-group', gate.groupId)">
          <img :src="agentLogo(gate.agentKind, theme)" alt="" />
          <span class="home-attention-copy">
            <strong>{{ t('home.attentionItem', { agent: agentLabel(gate.agentKind), type: t(`humanGate.type.${gate.type}`) }) }}</strong>
            <small>{{ gate.groupName }}</small>
          </span>
          <ChevronForwardOutline aria-hidden="true" />
        </button>
      </section>

      <section v-if="showSetupGuide || showRecoveryGuide" class="home-setup-notice" :class="{ 'setup-guide': showSetupGuide, 'home-recovery-notice': showRecoveryGuide }" :aria-label="t('setupGuide.title')">
        <h2>{{ t(showRecoveryGuide ? 'home.recoveryTitle' : 'setupGuide.title') }}</h2>
        <p>{{ t(showRecoveryGuide ? 'home.recoveryBody' : 'setupGuide.detectBody') }}</p>
        <footer>
          <button class="secondary-button compact" type="button" :disabled="refreshing" @click="$emit('refresh-agents')">{{ t('home.refresh') }}</button>
          <button class="primary-button compact" type="button" @click="$emit('open-agent-manager')">{{ t('home.openSettings') }}</button>
        </footer>
      </section>

      <form class="home-task-composer" :aria-label="t('home.taskComposer')" :aria-busy="busy" @submit.prevent="submit">
        <div class="home-task-context">
          <button class="home-directory-button" type="button" :disabled="busy || picking" :title="workdir" @click="chooseDirectory">
            <FolderOutline aria-hidden="true" />
            <span>{{ workdir || t('home.chooseDirectory') }}</span>
          </button>
          <label class="home-write-choice">
            <input v-model="allowWrite" type="checkbox" :disabled="busy" />
            {{ t('home.allowWrite') }}
          </label>
        </div>
        <textarea v-model="text" rows="3" :placeholder="t('home.taskPlaceholder')" :aria-label="t('home.taskPlaceholder')" :disabled="busy" @keydown="handleKeydown" />
        <div class="home-task-members" role="group" :aria-label="t('home.chooseMembers')">
          <button v-for="agent in choices" :key="agent.kind" class="home-agent-choice" :class="{ selected: selectedKinds.includes(agent.kind) }" type="button" :aria-pressed="selectedKinds.includes(agent.kind)" :disabled="busy" @click="toggleMember(agent.kind)">
            <img :src="agent.logo || agentLogo(agent.kind, theme)" alt="" />
            <span>{{ agent.label }}</span>
          </button>
          <span v-if="!choices.length && !discovering" class="home-task-no-agents">{{ t('home.noReadyAgents') }}</span>
        </div>
        <div class="home-task-actions">
          <label class="home-mode-choice">
            <span>{{ t('composer.responseMode') }}</span>
            <select v-model="mode" :disabled="busy || selectedKinds.length < 2">
              <option value="manual">{{ t(selectedKinds.length > 1 ? 'composer.concurrentResponses' : 'composer.manual') }}</option>
              <option value="auto">{{ t('composer.auto') }}</option>
              <option value="auto-beta">{{ t('composer.autoBeta') }}</option>
            </select>
          </label>
          <button class="primary-button home-task-send" type="submit" :disabled="!canSubmit">
            <ArrowUpOutline aria-hidden="true" />
            <span>{{ t(busy ? 'home.startingTask' : 'home.startTask') }}</span>
          </button>
        </div>
        <p v-if="error" class="home-task-error" role="alert">{{ error }}</p>
      </form>
      <p class="home-task-hint">{{ t('home.taskHint') }}</p>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ArrowUpOutline, CheckmarkCircleOutline, ChevronForwardOutline, FolderOutline, RefreshOutline, WarningOutline } from '@vicons/ionicons5'
import { agentLabel, agentLogo } from '../catalog.js'
import { t } from '../i18n.js'
import { readProductPreference, writeProductPreference } from '../product-preferences.js'

const props = defineProps({
  awaitingDecisionGates: { type: Array, default: () => [] },
  discovering: { type: Boolean, default: false },
  candidateAgents: {type:Array,default:null},
  groups: { type: Array, required: true },
  onboardingCompleted: { type: Boolean, required: true },
  readyAgents: { type: Array, required: true },
  refreshing: { type: Boolean, required: true },
  theme: { type: String, required: true },
  startTask: { type: Function, required: true },
  pickDirectory: { type: Function, required: true },
})
defineEmits(['open-agent-manager', 'refresh-agents', 'select-group'])
function preference(name, fallback) {
  try { return readProductPreference(name) || fallback } catch { return fallback }
}
const text = ref('')
const workdir = ref(preference('home-workdir', ''))
const savedMode = preference('home-mode', 'manual')
const mode = ref(['manual', 'auto', 'auto-beta'].includes(savedMode) ? savedMode : 'manual')
const selectedKinds = ref([])
const allowWrite = ref(false)
const busy = ref(false)
const picking = ref(false)
const error = ref('')
const choices = computed(() => props.candidateAgents || props.readyAgents)
watch(() => choices.value.map(agent => agent.kind).join('\0'), () => {
  let saved = []
  try { saved = JSON.parse(preference('home-members', '[]')) } catch { /* Invalid preferences fall back to recent members. */ }
  if (!Array.isArray(saved)) saved = []
  const recent = props.groups.slice().sort((a, b) => (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0))[0]
  const candidates = selectedKinds.value.length ? selectedKinds.value : saved.length ? saved : recent?.agentKinds || []
  const ready = new Set(choices.value.map(agent => agent.kind))
  selectedKinds.value = [...new Set(candidates)].filter(kind => ready.has(kind))
  if (!selectedKinds.value.length && choices.value.length) selectedKinds.value = [choices.value[0].kind]
  if (!workdir.value && recent?.workdir) workdir.value = recent.workdir
}, { immediate: true })
const readyCount = computed(() => props.readyAgents.length)
const homeMode = computed(() => props.groups.length ? 'workspace' : readyCount.value ? 'first-task' : 'setup')
const homeNeedsAttention = computed(() => !props.discovering && !readyCount.value)
const showSetupGuide = computed(() => props.onboardingCompleted && homeMode.value === 'setup' && !props.discovering)
const showRecoveryGuide = computed(() => props.onboardingCompleted && homeMode.value === 'workspace' && homeNeedsAttention.value)
const homeWorkspaceSummary = computed(() => props.discovering ? t('onboarding.detecting') : homeNeedsAttention.value ? t('home.setupNeeded') : t('home.workspaceSummary', { agents: readyCount.value, conversations: props.groups.length }))
const canSubmit = computed(() => !busy.value && !picking.value && Boolean(text.value.trim() && workdir.value && selectedKinds.value.length))
function toggleMember(kind) {
  selectedKinds.value = selectedKinds.value.includes(kind) ? selectedKinds.value.filter(value => value !== kind) : [...selectedKinds.value, kind]
}
async function chooseDirectory() {
  picking.value = true
  error.value = ''
  try {
    const path = await props.pickDirectory()
    if (path) workdir.value = path
  } catch { error.value = t('home.directoryFailed') }
  finally { picking.value = false }
}
function handleKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void submit()
  }
}
async function submit() {
  if (!canSubmit.value) return
  const verified = new Set(props.readyAgents.map(agent => agent.kind))
  if(selectedKinds.value.some(kind=>!verified.has(kind))){error.value=t('home.confirmingMembers');return}
  busy.value = true
  error.value = ''
  const request = { text: text.value.trim(), agentKinds: [...selectedKinds.value], workdir: workdir.value, allowWrite: allowWrite.value, mode: selectedKinds.value.length === 1 ? 'manual' : mode.value }
  try {
    const started = await props.startTask(request)
    if (!started) { error.value = t('home.taskFailed'); return }
    try {
      writeProductPreference('home-members', JSON.stringify(request.agentKinds))
      writeProductPreference('home-workdir', request.workdir)
      writeProductPreference('home-mode', request.mode)
    } catch { /* Task execution succeeds independently of preference storage. */ }
    text.value = ''
  } catch { error.value = t('home.taskFailed') }
  finally { busy.value = false }
}
</script>

<style scoped>
.home-welcome { display: flex; flex-direction: column; height: 100%; gap: 24px; padding: 32px clamp(20px, 5vw, 80px) 24px; }
.home-welcome-header { flex: 1 0 220px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; padding: 20px 0; border: 0; text-align: center; }
.home-welcome-header .home-signature { margin: 0; font-family: 'Palatino Linotype', 'Book Antiqua', Georgia, serif; font-size: clamp(72px, 8vw, 108px); font-weight: 400; font-style: italic; line-height: 1; letter-spacing: -6px; color: var(--text); }
.home-signature span { color: #d7a67d; }
.home-welcome-header .home-welcome-question { margin: 0; color: var(--text); font-size: clamp(22px, 2.4vw, 32px); line-height: 1.5; }
.home-welcome-header .home-workspace-state { font-size: 12px; opacity: .8; }
.home-task-area { width: min(860px, 100%); margin: 0 auto; }
.home-task-composer {
  padding: 16px 18px;
  border: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  border-radius: 24px;
  background: color-mix(in srgb, var(--surface) 60%, transparent);
  box-shadow: 0 6px 20px rgb(0 0 0 / 5%);
  backdrop-filter: blur(4px);
  transition: background-color 160ms ease, border-color 160ms ease;
}
.home-task-composer:focus-within {
  background: color-mix(in srgb, var(--surface) 76%, transparent);
  border-color: color-mix(in srgb, var(--border) 85%, transparent);
}
.home-task-context, .home-task-actions, .home-task-members { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.home-directory-button { min-width: 0; max-width: 65%; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font: inherit; cursor: pointer; }
.home-directory-button span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.home-directory-button svg { width: 18px; height: 18px; flex-shrink: 0; }
.home-write-choice { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
.home-task-composer textarea { display: block; width: 100%; min-height: 72px; max-height: 220px; resize: vertical; padding: 12px 8px; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 16px; line-height: 1.6; }
.home-task-composer textarea:focus-visible { outline: 1px solid var(--border); border-radius: 8px; }
.home-task-members { padding: 6px 0 14px; }
.home-agent-choice { display: flex; align-items: center; gap: 7px; padding: 7px 10px; border: 1px solid var(--border); border-radius: 999px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; }
.home-agent-choice img { width: 20px; height: 20px; object-fit: contain; }
.home-agent-choice.selected { color: var(--text); background: var(--surface-hover); border-color: var(--accent); }
.home-task-actions { justify-content: space-between; }
.home-mode-choice { display: flex; gap: 8px; align-items: center; color: var(--muted); font-size: 12px; }
.home-mode-choice select { max-width: 200px; padding: 7px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; }
.home-task-send svg { width: 18px; height: 18px; }
.home-task-hint { margin: 10px 0 0; text-align: center; color: var(--muted); font-size: 11px; }
.home-task-error { color: var(--danger, #db765e); font-size: 13px; margin: 10px 0 0; }
.home-task-no-agents { color: var(--muted); font-size: 12px; }
.home-setup-notice { display: block; margin-bottom: 16px; padding: 14px; }
.home-setup-notice h2 { font-size: 15px; }
.home-setup-notice p { margin: 8px 0; font-size: 13px; }
.home-setup-notice footer { display: flex; gap: 10px; margin-top: 12px; }
.home-task-area .home-attention { margin-bottom: 16px; }
@media (max-width: 640px) {
  .home-welcome { padding: 20px 14px 18px; }
  .home-welcome-header { flex-basis: 170px; }
  .home-directory-button { max-width: 100%; }
  .home-mode-choice > span { display: none; }
}
</style>
