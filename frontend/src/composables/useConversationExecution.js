import { computed, ref, watch } from 'vue'
import { parseAgentAssignments, inspectAgentAssignments } from '../../../desktop/src/collaboration/agent-assignments.mjs'
import { agentLabel } from '../catalog.js'
import { MAX_ATTACHMENTS } from './useComposerAttachments.js'

export function useConversationExecution({
  activeGroup,
  activeRun,
  attachmentLimitMessage,
  composerAttachmentSupported,
  composerAttachments,
  composerContextVersion,
  composerMode,
  composerSkippedKinds,
  composerTargetKinds,
  composerTargetsReady,
  discardAttachments,
  draft,
  deliveryTaskId,
  historyContext = ref(null),
  importingAttachment,
  maxRounds,
  normalizeSnapshot,
  notify,
  readyAgentKinds,
  restoreComposerContext,
  roundSettingsOpen,
  safeAttachmentPayload,
  sendingGroupIds,
  serializeComposerContext,
  showError,
  snapshot,
  t,
  unlimitedRounds,
  workspace,
  captureComposerContext,
  clearComposerContext,
}) {
  const steeringGroupIds = ref(new Set())
  const queuingGroupIds = ref(new Set())
  const stoppingRunIds = ref(new Set())
  const recoveredFollowups = new Map()
  const queuingMessage = computed(() => queuingGroupIds.value.has(activeGroup.value?.id))
  const steeringMessage = computed(() => steeringGroupIds.value.has(activeGroup.value?.id))
  const stoppingRun = computed(() => {
    const groupId = activeGroup.value?.id
    const runId = activeRun.value?.runId
    return Boolean(groupId && runId && stoppingRunIds.value.has(`${groupId}:${runId}`))
  })
  const canSteerMessage = computed(() => activeGroup.value?.conversationType === 'direct'
    && activeGroup.value?.directAgentKind === 'codex'
    && typeof workspace.value?.steer === 'function'
    && (activeRun.value?.agentRuns || []).some(agent => agent.kind === 'codex'
      && ['running', 'waiting', 'in_progress'].includes(agent.status)
      && agent.events?.some(event => event.id === 'interaction' && event.title === 'steering_ready')))
  const canSendMessage = computed(() => (
    composerTargetsReady.value
    && composerTargetKinds.value.length > 0
    && !importingAttachment.value
    && composerAttachmentSupported.value
    && Boolean(draft.value.trim() || composerAttachments.value.length || deliveryTaskId?.value)
  ))

  function isGroupSending(groupId) {
    const current = sendingGroupIds.value
    if (current instanceof Set) return current.has(groupId)
    return Array.isArray(current) && current.includes(groupId)
  }

  function setGroupSending(groupId, value) {
    const next = new Set(sendingGroupIds.value instanceof Set ? sendingGroupIds.value : [])
    if (value) next.add(groupId)
    else next.delete(groupId)
    sendingGroupIds.value = next
  }

  async function sendMessage() {
    const group = activeGroup.value
    if (!group) return
    const groupId = group.id
    if (importingAttachment.value) return
    if (activeRun.value) {
      if (!canSteerMessage.value || composerAttachments.value.length || historyContext.value != null) return submit(true)
      if (steeringGroupIds.value.has(groupId) || !draft.value.trim()) return
      const text = draft.value.trim()
      steeringGroupIds.value = new Set([...steeringGroupIds.value, groupId])
      try {
        await workspace.value.steer(groupId, activeRun.value.runId, text)
        if (composerContextVersion) composerContextVersion.value += 1
        if (groupId === activeGroup.value?.id && draft.value.trim() === text) draft.value = ''
      } catch (error) { showError(error) }
      finally { steeringGroupIds.value = new Set([...steeringGroupIds.value].filter(id => id !== groupId)) }
      return
    }
    return submit(false)
  }

  async function submit(queue) {
    const group = activeGroup.value
    if (!group || (queue && typeof workspace.value?.enqueue !== 'function')) return
    const groupId = group.id, queuedRunId = activeRun.value?.runId
    if (queue ? queuingGroupIds.value.has(groupId) : isGroupSending(groupId)) return
    const contextVersion = composerContextVersion.value
    const text = draft.value.trim()
    const taskId = deliveryTaskId?.value || ''
    if (group.conversationType !== 'direct' && inspectAgentAssignments(text, group.agentKinds).incomplete) {
      notify(t('composer.assignmentIncomplete'))
      return
    }
    const attachments = composerAttachments.value.map(safeAttachmentPayload)
    const mode = composerMode.value
    const assignments = group.conversationType !== 'direct' ? parseAgentAssignments(text, group.agentKinds) : null
    const backendMode = assignments ? 'manual' : mode === 'auto-beta' ? 'auto' : mode
    if (!text && !attachments.length && !taskId) {
      notify(t('composer.messageRequired'))
      return
    }
    const targets = assignments ? assignments.map(step => step.kind) : [...composerTargetKinds.value]
    const skipped = [...composerSkippedKinds.value]
    if (!targets.length) {
      notify(t('composer.selectTarget'))
      return
    }
    if (targets.some(kind => !readyAgentKinds.value.has(kind))) {
      notify(t('error.agentUnavailable'))
      return
    }
    if (!composerAttachmentSupported.value || attachments.length > MAX_ATTACHMENTS) {
      notify(attachmentLimitMessage())
      return
    }
    const { mentionedAgentKinds, skillHints, knowledgeBaseHints } = serializeComposerContext(targets)
    const previousComposerContext = captureComposerContext()
    const selectedHistory = historyContext.value
    const beforeSendSnapshot = snapshot.value
    const previousAttachments = composerAttachments.value.map(attachment => ({ ...attachment }))
    const v4GroupRun = group.conversationType !== 'direct'
      && (backendMode === 'manual' || backendMode === 'auto')
      && (targets.length > 1 || backendMode === 'auto')
    clearComposerContext()
    composerAttachments.value = []
    roundSettingsOpen.value = false
    if (queue) queuingGroupIds.value = new Set([...queuingGroupIds.value, groupId])
    else setGroupSending(groupId, true)
    try {
      const request = {
        groupId,
        text,
        ...(selectedHistory === false ? { historyContext: false } : selectedHistory ? { historyContext: {
          groupIds: [...selectedHistory.groupIds],
          references: selectedHistory.references.map(({ id, hash }) => ({ id, hash })),
        } } : {}),
        ...(taskId ? { deliveryTaskId: taskId } : {}),
        targetKinds: targets,
        ...(mentionedAgentKinds.length ? { mentionedAgentKinds: mentionedAgentKinds.filter(kind => targets.includes(kind)) } : {}),
        skillHints,
        knowledgeBaseHints,
        attachments,
        mode: backendMode,
        ...(mode === 'auto-beta' && !assignments ? { discussionStyle: 'agent-led' } : {}),
        ...(v4GroupRun ? { protocol: 'v4' } : {}),
        maxRounds: maxRounds.value,
        ...(backendMode === 'auto' && unlimitedRounds.value ? { unlimitedRounds: true } : {}),
      }
      if (queue) await workspace.value.enqueue(request, queuedRunId)
      else await workspace.value.send(request)
      if (historyContext.value === selectedHistory) historyContext.value = null
      if (snapshot.value === beforeSendSnapshot) snapshot.value = normalizeSnapshot(await workspace.value.get())
      if (deliveryTaskId?.value === taskId) deliveryTaskId.value = ''
      if (skipped.length) {
        notify(t('composer.skippedUnavailable', { agents: skipped.map(agentLabel).join(', ') }))
      }
    } catch (error) {
      if (contextVersion === composerContextVersion.value && groupId === activeGroup.value?.id) {
        // A running reply must never overwrite the next draft typed meanwhile.
        if (!draft.value.trim() && !composerAttachments.value.length) {
          restoreComposerContext(previousComposerContext)
          composerAttachments.value = previousAttachments
        } else {
          draft.value = [previousComposerContext.draft, draft.value].filter(Boolean).join('\n\n')
          composerAttachments.value = [...previousAttachments, ...composerAttachments.value]
        }
      } else {
        void discardAttachments(previousAttachments)
      }
      showError(error)
    } finally {
      if (queue) queuingGroupIds.value = new Set([...queuingGroupIds.value].filter(id => id !== groupId))
      else setGroupSending(groupId, false)
    }
  }

  const queuedMessages = computed(() => (snapshot?.value?.queuedMessages || []).filter(item => item.groupId === activeGroup.value?.id))
  async function cancelFollowup(id) { return workspace.value.cancelFollowup(activeGroup.value.id, id) }
  function editFollowup(value) {
    if (value.groupId === activeGroup.value?.id && value.historyContext) {
      historyContext.value = null
      notify(t('history.reselect'))
    }
    if (value.groupId && value.groupId !== activeGroup.value?.id) {
      const previous = recoveredFollowups.get(value.groupId)
      recoveredFollowups.set(value.groupId, previous ? { ...value,
        text: [previous.text, value.text].filter(Boolean).join('\n\n'), attachments: [...previous.attachments, ...value.attachments] } : value)
      return
    }
    const text = [value.text, draft.value].filter(Boolean).join('\n\n')
    const current = captureComposerContext()
    restoreComposerContext({ ...current, draft: text,
      selectedAgentKinds: [...new Set([...(value.targetKinds || []), ...current.selectedAgentKinds])],
      selectedSkills: [...(value.skillHints || []), ...current.selectedSkills],
      selectedKnowledgeBases: [...(value.knowledgeBaseHints || []), ...current.selectedKnowledgeBases] })
    const ids = new Set(composerAttachments.value.map(item => item.id))
    composerAttachments.value = [...value.attachments.filter(item => !ids.has(item.id)), ...composerAttachments.value]
  }
  watch(() => activeGroup.value?.id, id => {
    const value = recoveredFollowups.get(id)
    if (value) { recoveredFollowups.delete(id); editFollowup(value) }
  }, { flush: 'post' })

  async function stopRun() {
    const groupId = activeGroup.value?.id
    const runId = activeRun.value?.runId
    if (!groupId || !runId) return
    const key = `${groupId}:${runId}`
    if (stoppingRunIds.value.has(key)) return
    stoppingRunIds.value = new Set([...stoppingRunIds.value, key])
    try {
      const accepted = await workspace.value.stop(groupId, runId)
      if (accepted === false) stoppingRunIds.value = new Set([...stoppingRunIds.value].filter(value => value !== key))
    } catch (error) {
      stoppingRunIds.value = new Set([...stoppingRunIds.value].filter(value => value !== key))
      showError(error)
    }
  }

  watch(() => [activeGroup.value?.id, activeRun.value?.runId], ([groupId, runId], [previousGroupId, previousRunId] = []) => {
    if (!previousGroupId || !previousRunId || previousGroupId !== groupId || previousRunId === runId) return
    stoppingRunIds.value = new Set([...stoppingRunIds.value]
      .filter(key => key !== `${previousGroupId}:${previousRunId}`))
  })
  watch(() => snapshot?.value?.runs, runs => {
    if (!Array.isArray(runs)) return
    const activeKeys = new Set(runs.map(run => `${run.groupId}:${run.runId}`))
    stoppingRunIds.value = new Set([...stoppingRunIds.value].filter(key => activeKeys.has(key)))
  })

  return { canSendMessage, canSteerMessage, steeringMessage, queuingMessage, stoppingRun, sendMessage, stopRun, queuedMessages, cancelFollowup, editFollowup }
}
