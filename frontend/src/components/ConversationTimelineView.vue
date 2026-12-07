<template>
  <p
    v-if="activeGroup.conversationType === 'direct'"
    class="visually-hidden direct-conclusion-live-status"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    {{ directConclusionLiveStatus }}
  </p>
  <p
    v-if="activeGroup.conversationType === 'direct'"
    class="visually-hidden direct-trace-event-live-status"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    {{ directTraceEventLiveStatus }}
  </p>

  <div class="conversation-timeline-shell">
    <slot name="task-toolbar" :workbench-available="workbenchAvailable" :workbench-open="workbenchOpen" :toggle-workbench="() => workbenchOpen = !workbenchOpen" />
    <nav
      v-if="parallelAvailable || (workbenchAvailable && !$slots['task-toolbar'])"
      class="conversation-reading-modes"
      :aria-label="parallelAvailable ? t('conversation.parallel.viewMode') : t('conversation.artifacts.title')"
    >
      <template v-if="parallelAvailable">
        <button type="button" :aria-pressed="String(parallelActive && !comparisonActive)" @click="setReadingMode('individual')"><ReaderOutline />{{ t('conversation.parallel.individual') }}</button>
        <button type="button" :aria-pressed="String(comparisonActive)" @click="setReadingMode('parallel')"><GridOutline />{{ t('conversation.parallel.title') }}</button>
        <button type="button" :aria-pressed="String(!parallelActive)" @click="setReadingMode('timeline')"><ReaderOutline />{{ t('conversation.parallel.timeline') }}</button>
        <button v-if="parallelActive && displayedRun" class="parallel-run-details" type="button" @click="openDisplayedRunTrace($event.currentTarget)"><TerminalOutline />{{ pendingGateCount ? t('progress.needsYou', { count: pendingGateCount }) : t('run.openDetails') }}</button>
      </template>
      <button
        v-if="workbenchAvailable && !$slots['task-toolbar']"
        class="artifact-workbench-toggle"
        type="button"
        :aria-pressed="String(workbenchOpen)"
        :title="t('conversation.artifacts.toggle')"
        @click="workbenchOpen = !workbenchOpen"
      >
        <FolderOpenOutline />{{ t('conversation.artifacts.toggle') }}
      </button>
    </nav>

    <div
      class="conversation-timeline-content"
      :class="{ 'has-artifact-workbench': workbenchOpen && workbenchAvailable }"
      :style="{ '--artifact-pane-width': `${workbenchWidth}px` }"
    >
      <div class="conversation-timeline" :class="{ 'is-parallel': parallelActive }">
        <ConversationProgress
          v-if="displayedRun && !parallelActive && activeGroup.conversationType !== 'direct'" :run="displayedRun" :agents="displayedRunAgentRuns"
          :kinds="displayedRunTargetKinds" :phase="displayedRunPhaseLabel" :active="Boolean(activeRun)"
          :compact="parallelAvailable" :gates="props.controller.conversationHumanGates?.value || []"
          :status-label="runStatusLabel" @open-details="openDisplayedRunTrace" />
        <ConversationMessageRail v-if="!parallelActive && !conversationEmptyVisible"
          :items="turnRailItems.map(turn => ({ ...turn, label: turnRailLabel(turn) }))"
          :scroller="messageScroller" :active-id="activeTurnRailId" :navigate="id => focusTurn(id, { scroll: false })" />
        <ConversationParallelView v-if="parallelActive" :controller="controller" :comparison="comparisonActive" :preparing="preparing" />
        <div v-else ref="messageScroller" class="message-scroll" :class="{ 'has-compact-progress': displayedRun && parallelAvailable }" @scroll="handleMessageScroll" @wheel.passive="pauseMessageFollow" @touchstart.passive="pauseMessageFollow" @pointerdown="pauseMessageFollow" @keydown="pauseMessageFollow">
    <section v-if="conversationEmptyVisible && !preparing" class="conversation-empty">
      <img class="conversation-empty-wordmark" :src="productWordmark" alt="Veil" />
      <Transition name="empty-showcase" mode="out-in">
        <div :key="emptyShowcaseIndex" class="conversation-empty-copy" aria-live="polite">
          <strong>{{ t(`conversation.emptyShowcase.${emptyShowcaseIndex}.title`) }}</strong>
          <p>{{ t(`conversation.emptyShowcase.${emptyShowcaseIndex}.body`) }}</p>
        </div>
      </Transition>
    </section>

    <div v-else class="message-stage">
      <div class="message-list">
        <ConversationMessageList :messages="timelineMessages" :controller="controller" />
        <ConversationActivityIndicator v-if="preparing" preparing class="conversation-preparing" />

        <section
          v-if="activeGroup.conversationType === 'direct' && directHumanGates.length"
          class="direct-human-gate-list"
          :aria-label="t('humanGate.pendingTitle')"
          aria-live="polite"
        >
          <article v-for="gate in directHumanGates" :key="gate.gateId" class="human-gate-card">
            <header>
              <span class="human-gate-agent">
                <span class="human-gate-agent-avatar" :class="{ cloud: isCloudAgentKind(gate.agentKind) }">
                  <img :src="agentLogo(gate.agentKind, theme)" alt="" />
                  <CloudOutline v-if="isCloudAgentKind(gate.agentKind)" aria-hidden="true" />
                </span>
                <strong>{{ agentLabel(gate.agentKind) }}</strong>
              </span>
              <small>{{ t(`humanGate.type.${gate.type}`) }}</small>
            </header>
            <p>{{ humanGateSummary(gate) }}</p>
            <form
              v-if="gate.type === 'input'"
              class="human-gate-input"
              @submit.prevent="submitHumanGateInput(gate)"
            >
              <input
                v-model="humanGateResponses[gate.gateId]"
                type="text"
                maxlength="32768"
                :placeholder="t('humanGate.inputPlaceholder')"
                :aria-label="t('humanGate.inputLabel')"
                :disabled="humanGateDecisionPending(gate.gateId)"
              />
              <div class="human-gate-options">
                <button
                  class="compact primary-button"
                  type="submit"
                  :disabled="humanGateDecisionPending(gate.gateId) || !humanGateResponse(gate.gateId)"
                >
                  <CheckmarkCircleOutline />
                  {{ t('humanGate.option.submitInput') }}
                </button>
                <button
                  class="compact secondary-button"
                  type="button"
                  :disabled="humanGateDecisionPending(gate.gateId)"
                  @click="cancelHumanGateInput(gate)"
                >
                  <CloseCircleOutline />
                  {{ t('humanGate.option.cancelInput') }}
                </button>
              </div>
            </form>
            <div v-else class="human-gate-options">
              <button
                v-for="option in gate.options"
                :key="option.optionId"
                class="compact"
                :class="optionApprovesHumanGate(option) ? 'primary-button' : 'secondary-button'"
                type="button"
                :disabled="humanGateDecisionPending(gate.gateId)"
                @click="decideHumanGate({ gateId: gate.gateId, optionId: option.optionId })"
              >
                <CheckmarkCircleOutline v-if="optionApprovesHumanGate(option)" />
                <CloseCircleOutline v-else />
                {{ humanGateOptionLabel(option) }}
              </button>
            </div>
          </article>
        </section>

        <details
          v-if="displayedRun && activeGroup.conversationType !== 'direct'"
          class="run-status-disclosure"
          :open="!parallelAvailable"
          @keydown.esc.stop="$event.currentTarget.open = !parallelAvailable"
        >
          <summary v-show="parallelAvailable">{{ t('run.openDetails') }}</summary>
        <section
          class="run-status-panel"
          :class="{
            direct: activeGroup.conversationType === 'direct',
            group: activeGroup.conversationType !== 'direct',
            solo: !isDisplayedCoordinatedRun,
            multi: isDisplayedCoordinatedRun,
            history: !activeRun,
          }"
          aria-live="polite"
        >
          <header class="run-status-header">
            <div v-if="!isDisplayedCoordinatedRun" class="direct-run-indicator" aria-hidden="true">
              <span
                class="run-agent-logo"
                :class="{ cloud: isCloudAgentKind(displayedRunAgentKind) }"
                :data-status="displayedRunAgentTone"
              >
                <img :src="agentLogo(displayedRunAgentKind, theme)" alt="" />
                <CloudOutline v-if="isCloudAgentKind(displayedRunAgentKind)" aria-hidden="true" />
              </span>
              <div v-if="displayedRunAgentTone === 'running'" class="typing-bars"><span /><span /><span /></div>
            </div>
            <div v-else class="relay-run-indicator" aria-hidden="true">
              <span
                v-for="(kind, index) in displayedRunTargetKinds"
                :key="kind"
                class="run-agent-logo relay-run-agent"
                :class="{ cloud: isCloudAgentKind(kind) }"
                :data-status="displayedRunAgentToneForKind(kind)"
                :style="{ '--avatar-index': index }"
              >
                <img :src="agentLogo(kind, theme)" alt="" />
                <CloudOutline v-if="isCloudAgentKind(kind)" aria-hidden="true" />
              </span>
            </div>
            <div class="run-status-copy">
              <strong>{{ displayedRunLabel }}</strong>
              <span
                v-if="!isDisplayedCoordinatedRun && (activeRun || !displayedRun.authoritative)"
                class="solo-run-status"
                :data-status="displayedRunAgentTone"
              >
                {{ runStatusLabel(displayedRunAgentStatus) }}
              </span>
              <div class="run-status-meta">
                <span v-if="displayedRunTopicRootId">
                  {{ t(activeRun
                    ? (activeGroup.conversationType === 'direct' ? 'conversation.activeTask' : 'conversation.activeTopic')
                    : 'conversation.retainedTopic') }}
                </span>
                <span v-if="runRoundProgress" class="run-round-progress">
                  {{ t(runRoundProgress.unlimited ? 'run.roundProgressUnlimited' : 'run.roundProgress', runRoundProgress) }}
                </span>
              </div>
              <div
                v-if="isDisplayedCoordinatedRun && displayedRunPhaseLabel"
                class="run-phase-feedback"
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                <span class="run-phase-feedback-label">{{ t('run.phaseFeedback') }}</span>
                <strong>{{ displayedRunPhaseLabel }}</strong>
                <small v-if="displayedRunPhaseSlots.length">
                  {{ t('run.phaseSlots', {
                    completed: displayedRunPhaseSlots.filter(slot => orchestrationSlotCompleted(slot.status)).length,
                    total: displayedRunPhaseSlots.length,
                  }) }}
                </small>
              </div>
            </div>
            <button
              v-if="activeGroup.conversationType !== 'direct' && displayedRunAgentRuns.length"
              class="icon-button run-details-button"
              type="button"
              :title="t('run.openDetails')"
              :aria-label="t('run.openDetails')"
              @click="openDisplayedRunTrace($event.currentTarget)"
            >
              <TerminalOutline />
            </button>
          </header>
          <div v-if="isDisplayedCoordinatedRun" class="run-agent-list" :aria-label="t('run.agents')">
            <button
              v-for="(kind, index) in displayedRunTargetKinds"
              :key="kind"
              class="run-agent-row"
              :data-status="displayedRunAgentToneForKind(kind)"
              :data-trace-agent-run-id="displayedRunAgentForKind(kind)?.agentRunId || undefined"
              :style="{ '--reveal-index': index }"
              type="button"
              :disabled="!displayedRunAgentForKind(kind)"
              :aria-label="displayedRunAgentTraceLabel(kind)"
              @click="openDisplayedTraceForAgent(kind, $event.currentTarget)"
            >
              <span
                class="run-agent-logo"
                :class="{ cloud: isCloudAgentKind(kind) }"
                :data-status="displayedRunAgentToneForKind(kind)"
                aria-hidden="true"
              >
                <img :src="agentLogo(kind, theme)" alt="" />
                <CloudOutline v-if="isCloudAgentKind(kind)" aria-hidden="true" />
              </span>
              <strong class="visually-hidden">{{ agentLabel(kind) }}</strong>
              <span class="run-agent-state">
                <span class="run-agent-motion" :data-status="displayedRunAgentToneForKind(kind)" aria-hidden="true">
                  <CheckmarkCircleOutline v-if="displayedRunAgentToneForKind(kind) === 'completed'" />
                  <CloseCircleOutline v-else-if="displayedRunAgentToneForKind(kind) === 'failed'" />
                  <span v-else-if="displayedRunAgentToneForKind(kind) === 'running'" class="run-agent-bars">
                    <i /><i /><i />
                  </span>
                  <WarningOutline v-else-if="displayedRunAgentToneForKind(kind) === 'partial'" />
                  <span v-else class="run-agent-dots"><i /><i /><i /></span>
                </span>
                <small class="visually-hidden" :class="displayedRunAgentToneForKind(kind)">
                  {{ runStatusLabel(displayedRunAgentStatusForKind(kind)) }}
                </small>
              </span>
            </button>
          </div>
          <div v-if="activeRunProgress.length && !activeRunHasAgentRuns" class="execution-details run-progress-details">
            <div class="execution-progress-header">
              <TerminalOutline />
              <span>{{ t('run.progress') }}</span>
              <small>{{ activeRunProgress.length }}</small>
            </div>
            <ol>
              <li v-for="(step, index) in activeRunProgress" :key="`${step.title}-${index}`">
                <span>{{ localizedStepTitle(step, index) }}</span>
                <small :class="runStatusTone(step.status)">{{ runStatusLabel(step.status) }}</small>
              </li>
            </ol>
          </div>
        </section>
        </details>
      </div>
    </div>
    </div>
    <Transition name="conversation-jump-to-latest">
      <button
        v-if="!parallelActive && showScrollToLatest"
        class="conversation-jump-to-latest"
        type="button"
        :data-tooltip="t('conversation.jumpToLatest')"
        :aria-label="t('conversation.jumpToLatest')"
        @click="scrollToLatest({ force: true, behavior: 'smooth' })"
      >
        <ArrowDownOutline aria-hidden="true" />
      </button>
    </Transition>
      </div>
      <ConversationArtifactWorkbench
        v-if="workbenchOpen && workbenchAvailable"
        :controller="controller"
        @close="workbenchOpen = false"
        @resize-start="startWorkbenchResize"
        @resize-key="resizeWorkbenchByKey"
      />
    </div>
  </div>

</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue'
import { ArrowDownOutline, CheckmarkCircleOutline, CloudOutline, CloseCircleOutline, FolderOpenOutline, GridOutline, ReaderOutline, TerminalOutline, WarningOutline } from '@vicons/ionicons5'
import { agentLabel, agentLogo, isCloudAgentKind } from '../catalog.js'
import { orchestrationSlotCompleted } from '../desktop-normalization.js'
import ConversationMessageList from './ConversationMessageList.vue'
import ConversationMessageRail from './ConversationMessageRail.vue'
import ConversationArtifactWorkbench from './ConversationArtifactWorkbench.vue'
import ConversationParallelView from './ConversationParallelView.vue'
import ConversationProgress from './ConversationProgress.vue'
import ConversationActivityIndicator from './ConversationActivityIndicator.vue'

const props = defineProps({
  controller: { type: Object, required: true },
})

const readingModes = reactive(new Map())
const pendingGateCount = computed(() => props.controller.conversationHumanGates?.value?.length || 0)
const preparing = computed(() => Boolean(sending?.value && !activeRun.value)
  || Boolean(activeRun.value && !activeRunHasAgentRuns.value))
const defaultReadingMode = ref('individual')
const workbenchOpen = ref(false)
const workbenchWidth = ref(420)
const workbenchAvailable = computed(() => typeof props.controller.localArtifacts?.value?.listArtifacts === 'function')
let workbenchResizeCleanup = null
try {
  const stored = localStorage.getItem('veil-group-reading-mode')
  if (['timeline', 'parallel', 'individual'].includes(stored)) defaultReadingMode.value = stored
} catch { /* Storage can be unavailable. */ }
const parallelAvailable = computed(() => activeGroup.value?.conversationType !== 'direct'
  && !conversationEmptyVisible.value
  && (activeGroup.value?.agentKinds?.length > 1
    || new Set(timelineMessages.value.map(message => message.agentKind).filter(Boolean)).size > 1))
const parallelActive = computed(() => parallelAvailable.value && (readingModes.get(activeGroup.value.id) || defaultReadingMode.value) !== 'timeline')
const comparisonActive = computed(() => parallelActive.value && (readingModes.get(activeGroup.value.id) || defaultReadingMode.value) === 'parallel')
function setReadingMode(mode) {
  readingModes.set(activeGroup.value.id, mode)
  defaultReadingMode.value = mode
  try { localStorage.setItem('veil-group-reading-mode', mode) } catch { /* Keep the in-memory preference. */ }
  if (mode === 'timeline') void nextTick(() => scrollToLatest())
}

function startWorkbenchResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  workbenchResizeCleanup?.()
  const startX = event.clientX
  const startWidth = workbenchWidth.value
  const move = (pointerEvent) => {
    const maximum = Math.max(320, Math.min(720, window.innerWidth * 0.55))
    workbenchWidth.value = Math.round(Math.max(320, Math.min(maximum, startWidth + startX - pointerEvent.clientX)))
  }
  const stop = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    workbenchResizeCleanup = null
  }
  workbenchResizeCleanup = stop
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
}

function resizeWorkbenchByKey(event) {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  const delta = event.key === 'ArrowLeft' ? 24 : -24
  const maximum = Math.max(320, Math.min(720, window.innerWidth * 0.55))
  workbenchWidth.value = Math.max(320, Math.min(maximum, workbenchWidth.value + delta))
}

onBeforeUnmount(() => workbenchResizeCleanup?.())

const {
  activeGroup,
  sending,
  activeRun,
  activeRunHasAgentRuns,
  activeRunProgress,
  activeTurnRailId,
  conversationEmptyVisible,
  directConclusionLiveStatus,
  directTraceEventLiveStatus,
  displayedRun,
  displayedRunAgentForKind,
  displayedRunAgentKind,
  displayedRunAgentRuns,
  displayedRunAgentStatus,
  displayedRunAgentStatusForKind,
  displayedRunAgentTone,
  displayedRunAgentToneForKind,
  displayedRunAgentTraceLabel,
  displayedRunLabel,
  displayedRunPhaseLabel,
  displayedRunPhaseSlots,
  displayedRunTargetKinds,
  displayedRunTopicRootId,
  emptyShowcaseIndex,
  focusTurn,
  handleMessageScroll,
  pauseMessageFollow,
  isDisplayedCoordinatedRun,
  localizedStepTitle,
  messageScroller,
  openDisplayedRunTrace,
  openDisplayedTraceForAgent,
  productWordmark,
  provisionalMessages,
  runRoundProgress,
  runStatusLabel,
  runStatusTone,
  scrollToLatest,
  showScrollToLatest,
  t,
  theme,
  timelineMessages,
  turnRailItems,
  turnRailLabel,
} = props.controller

const directHumanGates = computed(() => props.controller.directHumanGates?.value || [])
const humanGateDecisionPendingIds = computed(() => (
  props.controller.humanGateDecisionPendingIds?.value || []
))
const humanGateResponses = reactive({})
function decideHumanGate(payload) {
  return props.controller.decideHumanGate?.(payload)
}

function humanGateResponse(gateId) {
  return String(humanGateResponses[gateId] || '').trim()
}

function submitHumanGateInput(gate) {
  const option = gate?.options?.find(item => item.kind === 'respond')
  const response = humanGateResponse(gate?.gateId)
  if (!option || !response) return false
  return decideHumanGate({ gateId: gate.gateId, optionId: option.optionId, response })
}

function cancelHumanGateInput(gate) {
  const option = gate?.options?.find(item => item.kind === 'reject')
  return option ? decideHumanGate({ gateId: gate.gateId, optionId: option.optionId }) : false
}

function optionApprovesHumanGate(option) {
  return ['allow_once', 'allow_always', 'accept', 'respond'].includes(option?.kind)
}

function humanGateDecisionPending(gateId) {
  return humanGateDecisionPendingIds.value.includes(gateId)
}

function humanGateSummary(gate) {
  const key = {
    'Agent requests permission to continue a tool action.': 'humanGate.summary.permission',
    'Cost usage is unavailable for this Agent attempt.': 'humanGate.summary.budget',
    'This run requires a human decision.': 'humanGate.summary.decision',
    'The previous write-capable Agent attempt may already have changed the workspace.': 'humanGate.summary.retry',
    'The candidate and unresolved issues have remained unchanged for two rounds.': 'humanGate.summary.stalledCandidate',
    'The workspace-write synthesis attempt may have produced side effects, but its result is unknown.': 'humanGate.summary.unknownWriteSynthesis',
  }[gate?.summary]
  return key ? t(key) : gate?.summary || ''
}

function humanGateOptionLabel(option) {
  const optionIdKey = {
    'continue-discussion': 'humanGate.option.continueDiscussion',
    'stop-discussion': 'humanGate.option.stopDiscussion',
    'retry-once': 'humanGate.option.retryOnce',
    'cancel-retry': 'humanGate.option.cancelRetry',
    'retry-original-writer': 'humanGate.option.retryOriginalWriter',
    'replace-next-writer': 'humanGate.option.replaceNextWriter',
  }[option?.optionId]
  if (optionIdKey) return t(optionIdKey)
  const key = {
    allow_once: 'humanGate.option.allowOnce',
    allow_always: 'humanGate.option.allowAlways',
    reject_once: 'humanGate.option.reject',
    reject_always: 'humanGate.option.rejectAlways',
    accept: 'humanGate.option.acceptArtifact',
    reject: 'humanGate.option.rejectArtifact',
    reopen: 'humanGate.option.reopenTask',
  }[option?.kind]
  return key ? t(key) : option?.name || ''
}

</script>

<style scoped>
.conversation-timeline-shell {
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.conversation-timeline-shell > .conversation-reading-modes {
  min-width: 0;
  margin: 0;
}

.conversation-timeline-shell > .conversation-reading-modes .artifact-workbench-toggle {
  margin-left: auto;
}

.conversation-timeline-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
}

.conversation-timeline-content.has-artifact-workbench {
  grid-template-columns: minmax(0, 1fr) minmax(320px, var(--artifact-pane-width));
}

.conversation-timeline-content > .conversation-timeline {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.conversation-timeline > .message-scroll { flex: 1; height: auto; min-height: 0; }

@media (max-width: 900px) {
  .conversation-timeline-content.has-artifact-workbench {
    grid-template-columns: minmax(0, 1fr);
  }

  .conversation-timeline-content.has-artifact-workbench > .conversation-timeline {
    display: none;
  }
}

.direct-human-gate-list {
  display: grid;
  gap: 8px;
  margin: 4px 0;
}

.human-gate-card {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.human-gate-card header,
.human-gate-agent,
.human-gate-options {
  display: flex;
  align-items: center;
}

.human-gate-card header {
  justify-content: space-between;
  gap: 10px;
}

.human-gate-card header small {
  color: var(--accent-hover);
  font-size: 10px;
  font-weight: 700;
}

.human-gate-agent {
  min-width: 0;
  gap: 7px;
}

.human-gate-agent-avatar {
  position: relative;
  width: 22px;
  height: 22px;
  flex: 0 0 auto;
  display: block;
}

.human-gate-agent-avatar img {
  width: 22px;
  height: 22px;
  border-radius: 50%;
}

.human-gate-agent-avatar > svg {
  position: absolute;
  right: -4px;
  bottom: -3px;
  width: 12px;
  height: 12px;
  padding: 2px;
  border-radius: 50%;
  background: var(--surface-raised);
  color: var(--accent);
}

.human-gate-card p {
  margin: 0;
  color: var(--text-soft);
  font-size: 12px;
  line-height: 1.5;
}

.human-gate-options {
  flex-wrap: wrap;
  gap: 7px;
}

.human-gate-input {
  display: grid;
  gap: 10px;
}

.human-gate-input input {
  width: 100%;
  min-width: 0;
}

.human-gate-options button svg {
  width: 15px;
  height: 15px;
}

</style>
