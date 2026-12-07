const { ADOPTION_ACTION_STATUSES } = require('../collaboration/outcome-records.cjs')
const { normalizePermissionModes, permissionModeFor } = require('../agents/conversation-permissions.mjs')
const { statusForHumanGateOption } = require('../gates/human-gate-coordinator.cjs')
const { ATTACHMENT_FILE_EXTENSIONS } = require('../attachments/attachment-records.cjs')
const { registerDeliveryIpc } = require('./delivery-ipc.cjs')
const { loadedWorkPreferences, parseWorkPreferences } = require('../workspace/work-preferences.cjs')
const { WALLET_URL } = require('../agents/aiapi-wallet-service.cjs')
const path = require('node:path')
const { USAGE_URL } = require('../agents/deepseek-account-service.cjs')
const { revertWorkspaceChange } = require('../workspace/workspace-change-revert.cjs')
const { listCards, saveCard } = require('../workspace/handoff-cards.cjs')
const { searchHistory } = require('../workspace/history-memory.cjs')
const { getHistorySettings, saveHistorySettings } = require('../workspace/history-settings.cjs')
const { ConversationFolders } = require('../workspace/conversation-folders.cjs')

const LOCAL_GROUP_IDENTIFIER = /^[^\u0000-\u001f\u007f]{1,100}$/u
const LOCAL_RUN_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
const LOCAL_AGENT_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const HUMAN_GATE_IDENTIFIER = /^human-gate-[a-f0-9]{64}$/
const HUMAN_GATE_OPTION_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
const ARTIFACT_IDENTIFIER = /^artifact-[a-f0-9]{64}$/
const EVIDENCE_IDENTIFIER = /^evidence-[a-f0-9]{64}$/
const REVIEWER_FINDING_IDENTIFIER = /^reviewer-finding-[a-f0-9]{64}$/
const ADOPTION_IDENTIFIER = /^adoption-[a-f0-9]{64}$/
const AGENT_CONTROL_ACTIONS = new Set(['cancel', 'retry', 'replace'])
const ADOPTION_STATUS_SET = new Set(ADOPTION_ACTION_STATUSES)
const ADOPTION_REQUEST_KEYS = new Set([
  'artifactId', 'destinationRef', 'evidenceIds', 'findingIds',
  'previousAdoptionId', 'status', 'summary',
])
const MAX_ARTIFACT_REFERENCES = 256
const MAX_ARTIFACT_PREVIEW_BYTES = 512 * 1024
const TEXT_ARTIFACT_MEDIA_TYPES = new Set([
  'application/json', 'application/javascript', 'application/sql', 'application/xml',
  'application/x-ndjson', 'application/yaml', 'application/x-yaml',
])
const ARTIFACT_LIST_REQUEST_KEYS = new Set(['kind', 'operation', 'groupId'])
const ARTIFACT_PREVIEW_REQUEST_KEYS = new Set(['kind', 'operation', 'groupId', 'artifactId'])

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function normalizeWorkspaceProtocol(input) {
  if (!isPlainObject(input)) return input
  const selected = []
  if (Object.hasOwn(input, 'protocol')) {
    if (!['legacy', 'v4'].includes(input.protocol)) {
      throw new Error('LOCAL_MESSAGE_PROTOCOL_INVALID')
    }
    selected.push(input.protocol)
  }
  for (const key of ['harnessVersion', 'collaborationVersion']) {
    if (!Object.hasOwn(input, key)) continue
    if (![3, 4].includes(input[key])) throw new Error('LOCAL_MESSAGE_PROTOCOL_INVALID')
    selected.push(input[key] === 4 ? 'v4' : 'legacy')
  }
  if (Object.hasOwn(input, 'v4')) {
    if (typeof input.v4 !== 'boolean') throw new Error('LOCAL_MESSAGE_PROTOCOL_INVALID')
    selected.push(input.v4 ? 'v4' : 'legacy')
  }
  if (new Set(selected).size > 1) throw new Error('LOCAL_MESSAGE_PROTOCOL_INVALID')
  const normalized = { ...input, protocol: selected[0] || 'legacy' }
  delete normalized.harnessVersion
  delete normalized.collaborationVersion
  delete normalized.v4
  return normalized
}

function boundedIds(value, pattern) {
  return Array.isArray(value) && value.length <= 64
    && new Set(value).size === value.length
    && value.every(item => typeof item === 'string' && pattern.test(item))
}

function adoptionDestination(value) {
  if (!isPlainObject(value)) return null
  const keys = Reflect.ownKeys(value)
  if (value.kind === 'workspace-relative'
      && keys.length === 2 && keys.includes('kind') && keys.includes('path')
      && typeof value.path === 'string') {
    return { kind: value.kind, path: value.path }
  }
  if (value.kind === 'uri'
      && keys.length === 2 && keys.includes('kind') && keys.includes('uri')
      && typeof value.uri === 'string') {
    return { kind: value.kind, uri: value.uri }
  }
  return null
}

function normalizeAdoptionRequest(input) {
  if (!isPlainObject(input)
      || Reflect.ownKeys(input).some(key => (
        typeof key !== 'string' || !ADOPTION_REQUEST_KEYS.has(key)
      ))
      || !ARTIFACT_IDENTIFIER.test(String(input.artifactId || ''))
      || !ADOPTION_STATUS_SET.has(input.status)
      || !Object.hasOwn(input, 'destinationRef')
      || (Object.hasOwn(input, 'summary')
        && (typeof input.summary !== 'string' || !input.summary || input.summary.length > 4000))
      || (Object.hasOwn(input, 'evidenceIds')
        && !boundedIds(input.evidenceIds, EVIDENCE_IDENTIFIER))
      || (Object.hasOwn(input, 'findingIds')
        && !boundedIds(input.findingIds, REVIEWER_FINDING_IDENTIFIER))
      || (Object.hasOwn(input, 'previousAdoptionId')
        && input.previousAdoptionId !== null
        && !ADOPTION_IDENTIFIER.test(String(input.previousAdoptionId || '')))) {
    throw new Error('LOCAL_ADOPTION_REQUEST_INVALID')
  }
  const destinationRef = Object.hasOwn(input, 'destinationRef')
    ? adoptionDestination(input.destinationRef)
    : null
  if (Object.hasOwn(input, 'destinationRef') && !destinationRef) {
    throw new Error('LOCAL_ADOPTION_REQUEST_INVALID')
  }
  return {
    artifactId: input.artifactId,
    status: input.status,
    ...(Object.hasOwn(input, 'summary') ? { summary: input.summary } : {}),
    evidenceIds: Object.hasOwn(input, 'evidenceIds') ? input.evidenceIds : [],
    findingIds: Object.hasOwn(input, 'findingIds') ? input.findingIds : [],
    ...(destinationRef ? { destinationRef } : {}),
    previousAdoptionId: Object.hasOwn(input, 'previousAdoptionId')
      ? input.previousAdoptionId
      : null,
  }
}

function artifactReferencesForGroup(workspace, groupId) {
  if (typeof groupId !== 'string' || !LOCAL_GROUP_IDENTIFIER.test(groupId)
      || !workspace?.state?.groups?.some(group => group.id === groupId)) {
    throw new Error('LOCAL_GROUP_NOT_FOUND')
  }
  const references = new Set()
  const messages = workspace.state.messages || []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const hasAgentOutcome = message.role === 'agent'
      || (message.role === 'system'
        && message.agentKind
        && ['system.agentCallFailed', 'system.agentBudgetExhausted'].includes(message.system?.key))
    if (message.groupId !== groupId || !hasAgentOutcome) continue
    const artifactIds = message.trace?.context?.outcomeRefs?.artifactIds
    if (!Array.isArray(artifactIds)) continue
    for (const artifactId of artifactIds) {
      if (typeof artifactId === 'string' && ARTIFACT_IDENTIFIER.test(artifactId)) {
        references.add(artifactId)
        if (references.size >= MAX_ARTIFACT_REFERENCES) break
      }
    }
    if (references.size >= MAX_ARTIFACT_REFERENCES) break
  }
  return [...references]
}

function artifactSummary(artifact) {
  return {
    artifactId: artifact.artifactId,
    type: artifact.type,
    name: artifact.name,
    mediaType: artifact.contentRef?.mediaType || '',
    producedBy: {
      runId: artifact.producedBy.runId,
      agentRunId: artifact.producedBy.agentRunId,
      agentKind: artifact.producedBy.agentKind,
    },
    locationPath: artifact.locationRef?.kind === 'workspace-relative'
      ? artifact.locationRef.path
      : '',
    hasContent: Boolean(artifact.contentRef),
  }
}

function isTextArtifact(artifact) {
  const mediaType = String(artifact.contentRef?.mediaType || '').toLowerCase()
  return artifact.type === 'diff'
    || mediaType.startsWith('text/')
    || TEXT_ARTIFACT_MEDIA_TYPES.has(mediaType)
}

function readArtifactPreview(artifact, outcomeStore) {
  if (!artifact.contentRef || !outcomeStore?.contentBlobStore) {
    return { status: 'unavailable' }
  }
  if (artifact.contentRef.size > MAX_ARTIFACT_PREVIEW_BYTES) return { status: 'too-large' }
  if (!isTextArtifact(artifact)) return { status: 'unsupported' }
  let content
  try {
    const bytes = outcomeStore.contentBlobStore.read(artifact.contentRef)
    if (bytes.length > MAX_ARTIFACT_PREVIEW_BYTES || bytes.includes(0)) {
      return { status: 'unsupported' }
    }
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { status: 'unavailable' }
  }
  return { status: 'ready', content }
}

function artifactWorkbenchRequest(workspace, outcomeStore, input) {
  if (!isPlainObject(input) || input.kind !== 'artifact-workbench') {
    throw new Error('LOCAL_ARTIFACT_REQUEST_INVALID')
  }
  const keys = Reflect.ownKeys(input)
  if (input.operation === 'list'
      && keys.length === ARTIFACT_LIST_REQUEST_KEYS.size
      && keys.every(key => typeof key === 'string' && ARTIFACT_LIST_REQUEST_KEYS.has(key))) {
    const artifactIds = artifactReferencesForGroup(workspace, input.groupId)
    return artifactIds.flatMap((artifactId) => {
      try {
        const artifact = outcomeStore.getArtifactMetadata(artifactId)
        if (!artifact.locationRef && /^[A-Za-z0-9_-]+-conclusion\.txt$/u.test(artifact.name)) {
          return []
        }
        return [artifactSummary(artifact)]
      } catch {
        return []
      }
    })
  }
  if (input.operation === 'preview'
      && keys.length === ARTIFACT_PREVIEW_REQUEST_KEYS.size
      && keys.every(key => typeof key === 'string' && ARTIFACT_PREVIEW_REQUEST_KEYS.has(key))
      && typeof input.artifactId === 'string'
      && ARTIFACT_IDENTIFIER.test(input.artifactId)) {
    const artifactIds = artifactReferencesForGroup(workspace, input.groupId)
    if (!artifactIds.includes(input.artifactId)) throw new Error('LOCAL_ARTIFACT_NOT_FOUND')
    let artifact
    try { artifact = outcomeStore.getArtifactMetadata(input.artifactId) } catch {
      throw new Error('LOCAL_ARTIFACT_NOT_FOUND')
    }
    return {
      artifact: artifactSummary(artifact),
      preview: readArtifactPreview(artifact, outcomeStore),
    }
  }
  throw new Error('LOCAL_ARTIFACT_REQUEST_INVALID')
}

function sanitizeAdoptionSnapshot(record) {
  if (!isPlainObject(record)
      || !ADOPTION_IDENTIFIER.test(String(record.adoptionId || ''))
      || !ARTIFACT_IDENTIFIER.test(String(record.artifactId || ''))
      || !ADOPTION_STATUS_SET.has(record.status)
      || (record.previousAdoptionId !== null
        && !ADOPTION_IDENTIFIER.test(String(record.previousAdoptionId || '')))) {
    throw new Error('LOCAL_ADOPTION_RESPONSE_INVALID')
  }
  return {
    adoptionId: record.adoptionId,
    artifactId: record.artifactId,
    status: record.status,
    previousAdoptionId: record.previousAdoptionId,
  }
}

function registerCodexDesktopSessionsIpc({ registerTrustedHandle, getCodexDesktopSessions, getWorkspace, getCodexAccounts }) {
  const service = () => {
    const value = getCodexDesktopSessions?.()
    if (!value || !getWorkspace()) throw new Error('LOCAL_CODEX_DESKTOP_UNAVAILABLE')
    return value
  }
  const group = id => {
    if (typeof id !== 'string' || !LOCAL_GROUP_IDENTIFIER.test(id)) throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    const value = getWorkspace()?.state.groups.find(item => item.id === id)
    if (!value || value.conversationType !== 'direct' || value.directAgentKind !== 'codex') {
      throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    }
    return id
  }
  registerTrustedHandle('local-codex-desktop:list', (...args) => {
    if (args.length) throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    return service().list()
  })
  registerTrustedHandle('local-codex-desktop:link', (runtimeId, threadId) => {
    if (typeof runtimeId !== 'string' || typeof threadId !== 'string') throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    return service().link(runtimeId, threadId)
  })
  registerTrustedHandle('local-codex-desktop:refresh', id => service().refresh(group(id)))
  registerTrustedHandle('local-codex-desktop:status', id => service().status(group(id)))
  registerTrustedHandle('local-codex-desktop:earlier', id => service().earlier(group(id)))
  registerTrustedHandle('local-codex-desktop:continue-relay', async (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    const id = group(args[0])
    if (!(await getCodexAccounts?.()?.get())?.relayAvailable) throw new Error('LOCAL_CODEX_RELAY_UNAVAILABLE')
    return service().prepareRelayContinuation(id)
  })
}

function registerDesktopIpc(options) {
  const sharedSsh = () => {
    const service = options.getSharedSshServers?.()
    if (!service) throw new Error('SHARED_SSH_UNAVAILABLE')
    return service
  }
  options.registerTrustedHandle('shared-ssh:list', (...args) => {
    if (args.length) throw new Error('SHARED_SSH_INVALID')
    return sharedSsh().list()
  })
  options.registerTrustedHandle('shared-ssh:save', (...args) => {
    if (args.length !== 1) throw new Error('SHARED_SSH_INVALID')
    return sharedSsh().save(args[0])
  })
  options.registerTrustedHandle('shared-ssh:remove', (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') throw new Error('SHARED_SSH_INVALID')
    return sharedSsh().remove(args[0])
  })
  options.registerTrustedHandle('shared-ssh:query', (...args) => {
    if (args.length !== 2 || args.some(value => typeof value !== 'string')) throw new Error('SHARED_SSH_INVALID')
    return sharedSsh().query(args[0], args[1])
  })
  registerDeliveryIpc(options)
  registerCodexIpc(options)
  registerAgentModelIpc(options)
  registerAiapiWalletIpc(options)
  registerDeepSeekAccountIpc(options)
  registerCodexDesktopSessionsIpc(options)
  const harness = () => {
    const service = options.getHarnessSessions?.()
    if (!service || !options.getWorkspace()) throw new Error('LOCAL_HARNESS_UNAVAILABLE')
    return service
  }
  options.registerTrustedHandle('local-harness-sessions:list', async (...args) => {
    if (args.length) throw new Error('LOCAL_HARNESS_INVALID')
    await options.ensureHarnessReady?.()
    return harness().list()
  })
  options.registerTrustedHandle('local-harness-sessions:link', async (runtimeId, sessionId) => {
    if (typeof runtimeId !== 'string' || typeof sessionId !== 'string') throw new Error('LOCAL_HARNESS_INVALID')
    await options.ensureHarnessReady?.()
    return harness().link(runtimeId, sessionId)
  })
  options.registerTrustedHandle('local-harness-sessions:refresh', async id => {
    if (typeof id !== 'string' || !LOCAL_GROUP_IDENTIFIER.test(id)) throw new Error('LOCAL_HARNESS_INVALID')
    if (harness().linked(id)) await options.ensureHarnessReady?.()
    return harness().refresh(id)
  })
  options.registerTrustedHandle('local-harness-sessions:set-removed', (...args) => {
    const [runtimeId, sessionId, removed] = args
    if (args.length !== 3 || typeof runtimeId !== 'string' || typeof sessionId !== 'string' || typeof removed !== 'boolean') throw new Error('LOCAL_HARNESS_INVALID')
    return harness().setRemoved(runtimeId, sessionId, removed)
  })
  const conversationFolders = new ConversationFolders(options.getWorkspace)
  for (const method of ['get', 'save', 'remove', 'move']) {
    options.registerTrustedHandle(`local-workspace:folders-${method}`, (...args) => {
      if (args.length !== (method === 'get' ? 0 : 1)) throw new Error('CONVERSATION_FOLDER_INVALID')
      return conversationFolders[method](...args)
    })
  }
  const {
    app,
    attachmentIdsFromSnapshot,
    attachments,
    customAgentStore,
    dialog,
    getAttachmentStore,
    getAgentConnectors,
    getKnowledgeConnectors,
    getMainWindow,
    getOutcomeStore,
    getSkillTrustStore,
    getWorkspace,
    getWorkBuddySettings,
    installer,
    isShutdownStarted,
    knowledgeBaseStore,
    knowledgeBaseGuideUrl,
    loadKnowledgeBaseSources,
    localAgentCatalog,
    openExternalUrl,
    refreshLocalAgentState,
    registerTrustedHandle,
    skillCatalog,
  } = options

  registerTrustedHandle('local-workspace:list-handoffs', () => listCards(getWorkspace()))
  registerTrustedHandle('local-workspace:search-history', input => require('../workspace/history-background.cjs').search(getWorkspace(), input))
  registerTrustedHandle('local-workspace:get-history-settings', groupId => getHistorySettings(getWorkspace(), groupId))
  registerTrustedHandle('local-workspace:save-history-settings', input => saveHistorySettings(getWorkspace(), input))
  registerTrustedHandle('local-workspace:save-handoff', input => saveCard(getWorkspace(), input))
  registerTrustedHandle('local-workspace:get', async (...args) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    if (args.length === 1) {
      const outcomeStore = getOutcomeStore?.()
      if (!outcomeStore) throw new Error('LOCAL_OUTCOME_STORE_UNAVAILABLE')
      if (args[0]?.operation === 'export') {
        const input = args[0]
        const result = artifactWorkbenchRequest(workspace, outcomeStore, { ...input, operation: 'preview' })
        const artifact = outcomeStore.getArtifactMetadata(result.artifact.artifactId)
        if (!artifact.contentRef) throw new Error('LOCAL_ARTIFACT_NOT_FOUND')
        const bytes = outcomeStore.contentBlobStore.read(artifact.contentRef)
        const filename = path.basename(artifact.name).replace(/[\\/\x00-\x1f:*?"<>|]/g, '_')
        const chosen = await dialog.showSaveDialog(getMainWindow(), { defaultPath: path.join(app.getPath('desktop'), filename) })
        if (chosen.canceled || !chosen.filePath) return { saved: false }
        const fs = require('node:fs')
        try { fs.writeFileSync(chosen.filePath, bytes, { flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW }) }
        catch { throw new Error('LOCAL_ARTIFACT_EXPORT_FAILED') }
        return { saved: true }
      }
      return artifactWorkbenchRequest(workspace, outcomeStore, args[0])
    }
    if (args.length) throw new Error('LOCAL_ARTIFACT_REQUEST_INVALID')
    return workspace.snapshot()
  })
  registerTrustedHandle('local-workspace:refresh-agents', async () => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    installer.invalidateDetectionCache()
    skillCatalog?.invalidate()
    return refreshLocalAgentState()
  })
  const confirmFullAccess = async () => {
    const zh = String(app.getLocale?.() || '').toLowerCase().startsWith('zh')
    const result = await dialog.showMessageBox(getMainWindow(), {
      type: 'warning', title: zh ? 'Agent 完全权限' : 'Agent full access',
      message: zh ? '允许所选模型使用完全权限？' : 'Allow the selected Agents full access?',
      detail: zh ? '所选模型可执行命令并修改工作目录以外的文件。这不授予 Windows 管理员权限，仅设置此会话的模型调用。'
        : 'Selected Agents can execute commands and modify files outside the workspace. This does not grant administrator rights and applies to model calls for this conversation.',
      buttons: zh ? ['启用完全权限', '取消'] : ['Enable full access', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    })
    return result.response === 0
  }
  registerTrustedHandle('local-workspace:create-group', async (input) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    if (input?.agentPermissionModes != null) {
      const modes = normalizePermissionModes(input.agentPermissionModes, input, true)
      if (Object.values(modes).includes('full-access')) {
        if (input.allowWrite !== true) throw new Error('LOCAL_PERMISSION_INVALID')
        if (!await confirmFullAccess()) return workspace.snapshot()
      }
    }
    if (input?.codexFullAccess === true) {
      if (input.conversationType !== 'direct' || input.directAgentKind !== 'codex' || input.allowWrite !== true) throw new Error('LOCAL_PERMISSION_INVALID')
      if (!await confirmFullAccess()) return workspace.snapshot()
    }
    return workspace.createGroup(input || {})
  })
  registerTrustedHandle('local-workspace:update-group', async (groupId, input) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    if (input?.agentPermissionModes != null) {
      const group = workspace.getGroup(String(groupId || ''))
      if (workspace.isGroupBusy(group.id)) throw new Error('LOCAL_GROUP_RUNNING')
      const next = { ...group, ...input }
      const modes = normalizePermissionModes(input.agentPermissionModes, next, true)
      if (Object.values(modes).includes('full-access') && !next.allowWrite) throw new Error('LOCAL_PERMISSION_INVALID')
      if (Object.entries(modes).some(([kind, mode]) => mode === 'full-access' && permissionModeFor(group, kind) !== mode)
          && !await confirmFullAccess()) return workspace.snapshot()
    }
    if (input?.codexFullAccess === true) {
      const group = workspace.getGroup(String(groupId || ''))
      if (group.conversationType !== 'direct' || group.directAgentKind !== 'codex' || input.allowWrite === false) throw new Error('LOCAL_PERMISSION_INVALID')
      if (workspace.isGroupBusy(group.id)) throw new Error('LOCAL_GROUP_RUNNING')
      if (!group.codexFullAccess && !await confirmFullAccess()) return workspace.snapshot()
    }
    return workspace.updateGroup(String(groupId || ''), input || {})
  })
  registerTrustedHandle('local-workspace:delete-group', (groupId) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const normalizedGroupId = String(groupId || '')
    const candidates = attachmentIdsFromSnapshot(workspace.snapshot(), normalizedGroupId)
    workspace.deleteGroup(normalizedGroupId)
    const snapshot = workspace.snapshot()
    if (getAttachmentStore() && candidates.length) {
      try { attachments.discardUnreferenced(candidates, Number.POSITIVE_INFINITY) } catch { /* startup cleanup retries */ }
    }
    return snapshot
  })
  registerTrustedHandle('local-workspace:delete-message', (groupId, messageId) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const normalizedGroupId = String(groupId || '')
    const normalizedMessageId = String(messageId || '')
    const beforeMessages = [...workspace.snapshot().messages]
    workspace.deleteMessage(normalizedGroupId, normalizedMessageId)
    const snapshot = workspace.snapshot()
    if (getAttachmentStore()) {
      const retainedMessageIds = new Set(snapshot.messages.map(message => message.id))
      const deletedMessages = beforeMessages.filter(message => !retainedMessageIds.has(message.id))
      const candidates = attachmentIdsFromSnapshot({ messages: deletedMessages })
      if (candidates.length) {
        try { attachments.discardUnreferenced(candidates, Number.POSITIVE_INFINITY) } catch { /* startup cleanup retries */ }
      }
    }
    return snapshot
  })
  registerTrustedHandle('local-workspace:send', async (input) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const normalizedInput = normalizeWorkspaceProtocol(input)
    if ((!Array.isArray(normalizedInput?.targetKinds) || !normalizedInput.targetKinds.length)
        && normalizedInput?.routingMode !== 'automatic') {
      throw new Error('LOCAL_MESSAGE_TARGET_REQUIRED')
    }
    const desktopSessions = options.getCodexDesktopSessions?.()
    const harnessSessions = options.getHarnessSessions?.()
    if (harnessSessions?.linked(normalizedInput?.groupId)) {
      await options.ensureHarnessReady?.()
      const status = await harnessSessions.refresh(normalizedInput.groupId)
      if (status.running) throw new Error('LOCAL_HARNESS_BUSY')
    }
    if (desktopSessions?.linked(normalizedInput?.groupId)) {
      const status = await desktopSessions.refresh(normalizedInput.groupId)
      if (status.running) throw new Error('LOCAL_CODEX_DESKTOP_BUSY')
    }
    return workspace.sendMessage(normalizedInput)
  })
  registerTrustedHandle('local-workspace:enqueue', async (input, runId) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    if (typeof runId !== 'string' || !LOCAL_RUN_IDENTIFIER.test(runId)) throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    if (options.getHarnessSessions?.()?.linked(input?.groupId) || options.getCodexDesktopSessions?.()?.linked(input?.groupId)) {
      throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    }
    return workspace.followups.enqueue(normalizeWorkspaceProtocol(input), runId)
  })
  registerTrustedHandle('local-workspace:cancel-followup', (groupId, id) => {
    if (typeof groupId !== 'string' || !LOCAL_GROUP_IDENTIFIER.test(groupId)
      || typeof id !== 'string' || !/^followup-[a-f0-9-]{36}$/.test(id)) throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    return getWorkspace()?.followups.cancel(groupId, id)
  })
  registerTrustedHandle('local-workspace:revert-change', async (groupId, artifactId, filename) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const workdir = workspace.getGroup(groupId).workdir
    const authorize = () => {
      const group = workspace.getGroup(groupId)
      if (group.workdir !== workdir) throw new Error('LOCAL_CHANGE_PATH_INVALID')
      if (!group.allowWrite) throw new Error('LOCAL_CHANGE_WRITE_REQUIRED')
      if (workspace.state.groups.some(item => item.workdir === workdir && workspace.isGroupBusy(item.id))) throw new Error('LOCAL_CHANGE_RUN_ACTIVE')
    }
    authorize()
    const response = artifactWorkbenchRequest(workspace, options.getOutcomeStore?.(), {
      kind: 'artifact-workbench', operation: 'preview', groupId, artifactId,
    })
    if (response.artifact.type !== 'diff' || response.artifact.name !== 'workspace-changes.patch'
        || response.preview.status !== 'ready') throw new Error('LOCAL_CHANGE_PATH_INVALID')
    return revertWorkspaceChange({ workdir,
      content: response.preview.content, filename, authorize })
  })
  registerTrustedHandle('local-workspace:steer', async (groupId, runId, text) => {
    if (typeof groupId !== 'string' || !LOCAL_GROUP_IDENTIFIER.test(groupId)
        || typeof runId !== 'string' || !LOCAL_RUN_IDENTIFIER.test(runId)
        || typeof text !== 'string' || !text.trim() || text.length > 16000 || text.includes('\u0000')) throw new Error('LOCAL_MESSAGE_INVALID')
    return getWorkspace()?.steer(groupId, runId, text.trim())
  })
  registerTrustedHandle('local-workspace:stop', (groupId, runId) => {
    const workspace = getWorkspace()
    if (!workspace) return false
    const normalizedGroupId = String(groupId || '')
    const normalizedRunId = String(runId || '')
    if (!LOCAL_GROUP_IDENTIFIER.test(normalizedGroupId)
        || !LOCAL_RUN_IDENTIFIER.test(normalizedRunId)) return false
    return workspace.stop(normalizedGroupId, normalizedRunId)
  })
  registerTrustedHandle('local-workspace:control-agent', (
    groupId, runId, kind, action, replacementKind = '',
  ) => {
    const workspace = getWorkspace()
    if (!workspace) return false
    const normalizedGroupId = String(groupId || '')
    const normalizedRunId = String(runId || '')
    const normalizedKind = String(kind || '')
    const normalizedAction = String(action || '')
    const normalizedReplacement = String(replacementKind || '')
    if (!LOCAL_GROUP_IDENTIFIER.test(normalizedGroupId)
        || !LOCAL_RUN_IDENTIFIER.test(normalizedRunId)
        || !LOCAL_AGENT_IDENTIFIER.test(normalizedKind)
        || !AGENT_CONTROL_ACTIONS.has(normalizedAction)
        || (normalizedAction === 'replace'
          ? (!LOCAL_AGENT_IDENTIFIER.test(normalizedReplacement)
            || normalizedReplacement === normalizedKind)
          : Boolean(normalizedReplacement))) return false
    return workspace.controlAgent(
      normalizedGroupId,
      normalizedRunId,
      normalizedKind,
      normalizedAction,
      normalizedReplacement,
    )
  })
  registerTrustedHandle('local-workspace:decide-human-gate', (gateId, decision) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const normalizedGateId = String(gateId || '')
    const optionId = typeof decision?.optionId === 'string' ? decision.optionId : ''
    const hasResponse = Object.hasOwn(decision || {}, 'response')
    const response = hasResponse && typeof decision.response === 'string'
      ? decision.response.trim()
      : ''
    const hasStatus = Object.hasOwn(decision || {}, 'status')
    const requestedStatus = hasStatus ? decision.status : ''
    if (!HUMAN_GATE_IDENTIFIER.test(normalizedGateId)
        || !HUMAN_GATE_OPTION_IDENTIFIER.test(optionId)
        || !isPlainObject(decision)
        || (hasStatus && !['approved', 'rejected'].includes(requestedStatus))
        || (hasResponse && (!response || response.length > 32 * 1024))
        || Reflect.ownKeys(decision).some(key => !['status', 'optionId', 'response'].includes(key))) {
      throw new Error('HUMAN_GATE_DECISION_INVALID')
    }
    const gates = workspace.listHumanGates()
    const gate = Array.isArray(gates)
      ? gates.find(candidate => candidate.gateId === normalizedGateId)
      : null
    const option = gate?.options?.find(candidate => candidate.optionId === optionId)
    let status = ''
    try { status = statusForHumanGateOption(option) } catch {}
    if (!status || (hasStatus && requestedStatus !== status)) {
      throw new Error('HUMAN_GATE_DECISION_INVALID')
    }
    if ((gate?.type === 'input' && status === 'approved' && !response)
        || (gate?.type !== 'input' && hasResponse)
        || (status !== 'approved' && hasResponse)) {
      throw new Error('HUMAN_GATE_DECISION_INVALID')
    }
    return workspace.decideHumanGate(normalizedGateId, {
      status, optionId, ...(response ? { response } : {}),
    })
  })
  registerTrustedHandle('local-outcome:record-adoption', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_ADOPTION_REQUEST_INVALID')
    const outcomeStore = getOutcomeStore?.()
    if (!outcomeStore || typeof outcomeStore.recordHumanAdoption !== 'function') {
      throw new Error('LOCAL_OUTCOME_STORE_UNAVAILABLE')
    }
    return sanitizeAdoptionSnapshot(
      outcomeStore.recordHumanAdoption(normalizeAdoptionRequest(args[0])),
    )
  })
  registerTrustedHandle('local-workspace:pick-directory', async () => {
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? '' : result.filePaths[0]
  })
  registerTrustedHandle('local-workspace:default-directory', () => app.getPath('documents'))
  registerTrustedHandle('local-agent-installer:catalog', async () => localAgentCatalog())
  registerTrustedHandle('local-workbuddy:settings', () => getWorkBuddySettings())
  registerTrustedHandle('local-work-preferences:get', () => loadedWorkPreferences(getWorkspace()?.state.workPreferences))
  registerTrustedHandle('local-work-preferences:save', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_WORK_PREFERENCES_INVALID')
    const value = parseWorkPreferences(args[0])
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    if (workspace.activeRuns.size || workspace.preparingRuns?.size) throw new Error('LOCAL_WORK_PREFERENCES_BUSY')
    const previous = workspace.state.workPreferences
    workspace.state.workPreferences = value
    try { workspace.save() } catch (error) {
      if (previous) workspace.state.workPreferences = previous
      else delete workspace.state.workPreferences
      throw error
    }
    workspace.emitChanged()
    return value
  })
  registerTrustedHandle('local-workbuddy:set-model', async (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > 120) {
      throw new Error('LOCAL_WORKBUDDY_MODEL_UNAVAILABLE')
    }
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const modelId = args[0]
    const settings = await getWorkBuddySettings()
    if (modelId && !settings.models.some(model => model.id === modelId)) {
      throw new Error('LOCAL_WORKBUDDY_MODEL_UNAVAILABLE')
    }
    if (workspace.activeRuns.size || workspace.preparingRuns?.size) {
      throw new Error('LOCAL_WORKBUDDY_BUSY')
    }
    const before = workspace.state.agentPreferences.workbuddy
    const runtime = workspace.state.agentRuntime.workbuddy
    workspace.state.agentPreferences.workbuddy = { ...before, modelId }
    delete workspace.state.agentRuntime.workbuddy
    try { workspace.save() } catch (error) {
      if (before) workspace.state.agentPreferences.workbuddy = before
      else delete workspace.state.agentPreferences.workbuddy
      if (runtime) workspace.state.agentRuntime.workbuddy = runtime
      throw error
    }
    await refreshLocalAgentState()
    return { ...settings, modelId }
  })
  registerTrustedHandle('local-agent-installer:skills', async (kind) => {
    const selectedKind = String(kind || '')
    if (customAgentStore.has(selectedKind)) {
      return { supported: false, skills: [], total: 0, limit: 0 }
    }
    return installer.skills(selectedKind)
  })
  registerTrustedHandle('local-skill-trust:list', () => {
    const store = getSkillTrustStore?.()
    if (!store) throw new Error('LOCAL_SKILL_TRUST_STORE_UNAVAILABLE')
    return store.list()
  })
  registerTrustedHandle('local-skill-trust:revoke', (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('LOCAL_SKILL_TRUST_REQUEST_INVALID')
    }
    const store = getSkillTrustStore?.()
    if (!store) throw new Error('LOCAL_SKILL_TRUST_STORE_UNAVAILABLE')
    return store.revoke(args[0])
  })
  registerTrustedHandle('local-agent-installer:state', () => installer.state())
  registerTrustedHandle('local-agent-installer:start', kind => installer.start(String(kind || '')))
  registerTrustedHandle('local-agent-installer:cancel', taskId => installer.cancel(String(taskId || '')))
  registerTrustedHandle('local-agent-installer:set-sidebar-visibility', (kind, visible) => {
    const workspace = getWorkspace()
    if (!workspace) throw new Error('LOCAL_WORKSPACE_UNAVAILABLE')
    return workspace.setSidebarVisibility(String(kind || ''), visible === true)
  })
  registerTrustedHandle('local-custom-agent:create', async (input) => {
    const locale = String(app.getLocale?.() || '').toLowerCase()
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: locale.startsWith('zh') ? '选择 Agent CLI 可执行文件' : 'Choose Agent CLI executable',
      properties: ['openFile'],
    })
    if (isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    if (result.canceled || !result.filePaths[0]) return { canceled: true }
    const agent = customAgentStore.create({
      label: input?.label,
      description: input?.description,
      args: input?.args,
      promptMode: input?.promptMode,
    }, result.filePaths[0])
    await refreshLocalAgentState()
    return { canceled: false, agent }
  })
  registerTrustedHandle('local-custom-agent:delete', async (kind) => {
    const selectedKind = String(kind || '')
    const referenced = (getWorkspace()?.snapshot().groups || []).some(group => (
      group?.directAgentKind === selectedKind
      || (Array.isArray(group?.agentKinds) && group.agentKinds.includes(selectedKind))
    ))
    if (referenced) throw new Error('CUSTOM_AGENT_IN_USE')
    customAgentStore.remove(selectedKind)
    await refreshLocalAgentState()
    return { deleted: true, kind: selectedKind }
  })
  registerTrustedHandle('local-agent-connector:list', async (...args) => {
    if (args.length) throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    connectors.refresh(await installer.detectedAgents())
    return connectors.list()
  })
  registerTrustedHandle('local-agent-connector:packages', (...args) => {
    if (args.length) throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    return connectors.packages()
  })
  registerTrustedHandle('local-agent-connector:import', async (...args) => {
    if (args.length) throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    const locale = String(app.getLocale?.() || '').toLowerCase()
    const result = await dialog.showOpenDialog(getMainWindow(), {
      title: locale.startsWith('zh') ? '导入 Agent Connector 包' : 'Import Agent Connector package',
      properties: ['openFile'],
      filters: [{ name: 'Agent Connector', extensions: ['json'] }],
    })
    if (isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    if (result.canceled || !result.filePaths[0]) return { canceled: true }
    return { canceled: false, package: connectors.importPackageFile(result.filePaths[0]) }
  })
  registerTrustedHandle('local-agent-connector:inspect', (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    return connectors.inspectPackage(args[0])
  })
  registerTrustedHandle('local-agent-connector:audit', (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    return connectors.auditPackage(args[0])
  })
  registerTrustedHandle('local-agent-connector:approve', async (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    const inspected = connectors.inspectPackage(args[0])
    const manifest = inspected.manifest
    const locale = String(app.getLocale?.() || '').toLowerCase()
    const slots = manifest.credentials.slots.map(slot => (
      `${slot.slotId} (${slot.type}${slot.required
        ? locale.startsWith('zh') ? '，必填' : ', required'
        : ''})`
    )).join(', ') || (locale.startsWith('zh') ? '无' : 'None')
    const destinations = manifest.outboundDestinations.join(', ')
      || (locale.startsWith('zh') ? '无' : 'None')
    const detail = locale.startsWith('zh')
      ? [
          `发布者：${inspected.publisher.name} (${inspected.publisher.id})`,
          `来源：${inspected.origin.filename}`,
          `来源哈希：${inspected.origin.sha256}`,
          `Connector：${manifest.connectorId} ${manifest.connectorVersion}`,
          `传输：${manifest.transport.type}/${manifest.transport.protocol}`,
          `权限：${manifest.permissionModes.join(', ')}`,
          `凭据槽：${slots}`,
          `外联目标：${destinations}`,
          `SDK Provider：${inspected.provider.id}`,
        ].join('\n')
      : [
          `Publisher: ${inspected.publisher.name} (${inspected.publisher.id})`,
          `Origin: ${inspected.origin.filename}`,
          `Origin hash: ${inspected.origin.sha256}`,
          `Connector: ${manifest.connectorId} ${manifest.connectorVersion}`,
          `Transport: ${manifest.transport.type}/${manifest.transport.protocol}`,
          `Permissions: ${manifest.permissionModes.join(', ')}`,
          `Credential slots: ${slots}`,
          `Outbound destinations: ${destinations}`,
          `SDK provider: ${inspected.provider.id}`,
        ].join('\n')
    const decision = await dialog.showMessageBox(getMainWindow(), {
      type: 'warning',
      title: locale.startsWith('zh') ? '批准 Agent Connector' : 'Approve Agent Connector',
      message: locale.startsWith('zh')
        ? '仅在确认发布者与权限范围后批准。'
        : 'Approve only after verifying the publisher and permission scope.',
      detail,
      buttons: locale.startsWith('zh') ? ['批准', '取消'] : ['Approve', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    if (decision.response !== 0) return { canceled: true }
    return { canceled: false, package: connectors.approvePackage(args[0]) }
  })
  for (const [channel, method] of [
    ['install', 'installPackage'],
    ['disable', 'disablePackage'],
    ['revoke', 'revokePackage'],
    ['upgrade', 'upgradePackage'],
    ['remove', 'removePackage'],
  ]) {
    registerTrustedHandle(`local-agent-connector:${channel}`, async (...args) => {
      if (args.length !== 1 || typeof args[0] !== 'string') {
        throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
      }
      const connectors = getAgentConnectors?.()
      if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
      const result = connectors[method](args[0])
      await refreshLocalAgentState()
      return result
    })
  }
  registerTrustedHandle('local-agent-connector:configure', async (...args) => {
    if (args.length !== 1 || !args[0] || typeof args[0] !== 'object'
        || Array.isArray(args[0])
        || Reflect.ownKeys(args[0]).sort().join(',') !== 'credentials,label,manifestId') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    const input = args[0]
    connectors.refresh(await installer.detectedAgents())
    const result = connectors.configure({
      manifestId: input.manifestId,
      label: input.label,
      credentials: input.credentials === null ? null : input.credentials,
    })
    await refreshLocalAgentState()
    return result
  })
  registerTrustedHandle('local-agent-connector:delete', async (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    const instanceId = String(args[0] || '')
    const referenced = (getWorkspace()?.snapshot().groups || []).some(group => (
      group?.directAgentKind === instanceId
      || (Array.isArray(group?.agentKinds) && group.agentKinds.includes(instanceId))
    ))
    if (referenced) throw new Error('AGENT_CONNECTOR_INSTANCE_IN_USE')
    const result = connectors.delete(instanceId)
    await refreshLocalAgentState()
    return result
  })
  registerTrustedHandle('local-agent-connector:test', async (...args) => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('AGENT_CONNECTOR_REQUEST_INVALID')
    }
    const connectors = getAgentConnectors?.()
    if (!connectors) throw new Error('AGENT_CONNECTOR_RUNTIME_UNAVAILABLE')
    connectors.refresh(await installer.detectedAgents())
    return connectors.test(args[0], app.getPath('userData'))
  })
  registerTrustedHandle('local-attachments:pick', async (remainingCapacity) => {
    attachments.availableStore()
    const limit = attachments.normalizePickLimit(remainingCapacity)
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openFile', 'multiSelections'],
      filters: [{
        name: 'Files',
        extensions: ATTACHMENT_FILE_EXTENSIONS,
      }],
    })
    if (isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    if (result.canceled) return { attachments: [], truncated: false }
    const filenames = result.filePaths.slice(0, limit)
    return {
      attachments: attachments.importFiles(filenames),
      truncated: result.filePaths.length > filenames.length,
    }
  })
  registerTrustedHandle('local-attachments:import', input => attachments.importBuffer(input))
  registerTrustedHandle('local-attachments:preview', id => attachments.preview(String(id || '')))
  registerTrustedHandle('local-attachments:open', id => attachments.open(String(id || '')))
  registerTrustedHandle('local-attachments:inspect', id => attachments.inspect(String(id || '')))
  registerTrustedHandle('local-attachments:discard', ids => attachments.discardUnreferenced(ids))
  registerTrustedHandle('local-knowledge-connector:list', (...args) => {
    if (args.length) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.list()
  })
  registerTrustedHandle('local-knowledge-connector:authorize', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.authorize(args[0])
  })
  registerTrustedHandle('local-knowledge-connector:revoke', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.revoke(args[0])
  })
  registerTrustedHandle('local-knowledge-connector:probe', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.probe(args[0])
  })
  registerTrustedHandle('local-knowledge-connector:search', (...args) => {
    if (args.length !== 2) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.search(args[0], args[1])
  })
  registerTrustedHandle('local-knowledge-connector:fetch', (...args) => {
    if (args.length !== 2) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.fetch(args[0], args[1])
  })
  registerTrustedHandle('local-knowledge-connector:snapshot', (...args) => {
    if (args.length !== 2) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.snapshot(args[0], args[1])
  })
  registerTrustedHandle('local-knowledge-connector:citation', (...args) => {
    if (args.length !== 2) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.citation(args[0], args[1])
  })
  registerTrustedHandle('local-knowledge-connector:select', (...args) => {
    if (args.length !== 2) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_REQUEST_INVALID')
    const connectors = getKnowledgeConnectors?.()
    if (!connectors) throw new Error('LOCAL_KNOWLEDGE_CONNECTOR_UNAVAILABLE')
    return connectors.select(args[0], args[1])
  })
  registerTrustedHandle('local-knowledge-base:status', async (kind = '') => (
    loadKnowledgeBaseSources(kind)
  ))
  registerTrustedHandle('local-knowledge-base:open-guide', async (kind, action) => {
    const url = knowledgeBaseGuideUrl(String(kind || ''), String(action || ''))
    if (!url) return false
    return openExternalUrl(url)
  })
  registerTrustedHandle('local-knowledge-base:pick-obsidian-vault', async () => {
    if (!knowledgeBaseStore) throw new Error('LOCAL_KNOWLEDGE_BASE_UNAVAILABLE')
    const result = await dialog.showOpenDialog(getMainWindow(), {
      properties: ['openDirectory', 'createDirectory'],
    })
    if (isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    if (result.canceled) return knowledgeBaseStore.state()
    knowledgeBaseStore.saveObsidianVaultPath(result.filePaths[0] || '')
    await getKnowledgeConnectors?.()?.refresh(true)
    return loadKnowledgeBaseSources()
  })
}

function registerCodexIpc({ registerTrustedHandle, getCodexAccounts, refreshLocalAgentState, dialog, getMainWindow }) {
  const service = () => {
    const value = getCodexAccounts?.()
    if (!value) throw new Error('LOCAL_CODEX_UNAVAILABLE')
    return value
  }
  registerTrustedHandle('local-codex:get', () => service().get())
  registerTrustedHandle('local-codex:refresh', () => service().refresh())
  registerTrustedHandle('local-codex:select-relay', async (...args) => {
    if (args.length || !dialog) throw new Error('LOCAL_CODEX_RELAY_PROFILE_INVALID')
    const result = await dialog.showOpenDialog(getMainWindow?.(), { properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length !== 1) return service().get()
    const snapshot = await service().setRelayDirectory(result.filePaths[0])
    await refreshLocalAgentState?.()
    return snapshot
  })
  registerTrustedHandle('local-codex:set-mode', async mode => {
    if (typeof mode !== 'string' || !['auto', 'account', 'relay'].includes(mode)) throw new Error('LOCAL_CODEX_MODE_INVALID')
    const result = await service().setMode(mode)
    await refreshLocalAgentState?.()
    return result
  })
  registerTrustedHandle('local-codex:set-proxy', async value => {
    if (typeof value !== 'string') throw new Error('LOCAL_CODEX_PROXY_INVALID')
    const result = await service().setProxy(value)
    await refreshLocalAgentState?.()
    return result
  })
}

function registerAgentModelIpc({ registerTrustedHandle, getAgentModels }) {
  const service = () => {
    const value = getAgentModels?.()
    if (!value) throw new Error('LOCAL_MODEL_CATALOG_UNAVAILABLE')
    return value
  }
  registerTrustedHandle('local-agent-models:get', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_MODEL_REQUEST_INVALID')
    return service().get(args[0])
  })
  registerTrustedHandle('local-agent-models:set', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_MODEL_REQUEST_INVALID')
    return service().set(args[0])
  })
}

function registerAiapiWalletIpc({ registerTrustedHandle, getAiapiWallet, openExternalUrl }) {
  const service = () => {
    const value = getAiapiWallet?.()
    if (!value) throw new Error('LOCAL_AIAPI_UNAVAILABLE')
    return value
  }
  registerTrustedHandle('local-aiapi-wallet:get', () => service().snapshot())
  registerTrustedHandle('local-aiapi-wallet:refresh', () => service().refresh())
  registerTrustedHandle('local-aiapi-wallet:save-key', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_AIAPI_KEY_INVALID')
    return service().saveKey(args[0])
  })
  registerTrustedHandle('local-aiapi-wallet:remove-key', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_AIAPI_REQUEST_INVALID')
    return service().removeKey()
  })
  registerTrustedHandle('local-aiapi-wallet:open', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_AIAPI_REQUEST_INVALID')
    return openExternalUrl?.(WALLET_URL) === true
  })
  registerTrustedHandle('local-aiapi-wallet:connect-account', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_AIAPI_REQUEST_INVALID')
    return service().connectAccount()
  })
  registerTrustedHandle('local-aiapi-wallet:disconnect-account', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_AIAPI_REQUEST_INVALID')
    return service().disconnectAccount()
  })
}

function registerDeepSeekAccountIpc({ registerTrustedHandle, getDeepSeekAccount, openExternalUrl }) {
  const service = () => {
    const value = getDeepSeekAccount?.()
    if (!value) throw new Error('LOCAL_DEEPSEEK_ACCOUNT_UNAVAILABLE')
    return value
  }
  registerTrustedHandle('local-deepseek-account:get', () => service().snapshot())
  registerTrustedHandle('local-deepseek-account:refresh', () => service().refresh())
  registerTrustedHandle('local-deepseek-account:save-key', (...args) => {
    if (args.length !== 1) throw new Error('LOCAL_DEEPSEEK_KEY_INVALID')
    return service().saveKey(args[0])
  })
  registerTrustedHandle('local-deepseek-account:remove-key', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_DEEPSEEK_REQUEST_INVALID')
    return service().removeKey()
  })
  registerTrustedHandle('local-deepseek-account:open-usage', (...args) => {
    if (args.length !== 0) throw new Error('LOCAL_DEEPSEEK_REQUEST_INVALID')
    return openExternalUrl?.(USAGE_URL) === true
  })
}

module.exports = { registerDesktopIpc, registerCodexDesktopSessionsIpc, registerCodexIpc, registerAgentModelIpc, registerAiapiWalletIpc, registerDeepSeekAccountIpc }
