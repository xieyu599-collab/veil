const { contextBridge, ipcRenderer, webUtils } = require('electron')

const MAX_ATTACHMENT_BYTES = 128 * 1024 * 1024
const ATTACHMENT_LIMITS = new Map([
  ['image/png', 8 * 1024 * 1024],
  ['image/jpeg', 8 * 1024 * 1024],
  ['image/gif', 8 * 1024 * 1024],
  ['image/webp', 8 * 1024 * 1024],
  ['audio/mpeg', 32 * 1024 * 1024],
  ['audio/wav', 64 * 1024 * 1024],
  ['audio/mp4', 64 * 1024 * 1024],
  ['video/mp4', MAX_ATTACHMENT_BYTES],
  ['video/quicktime', MAX_ATTACHMENT_BYTES],
  ['video/webm', MAX_ATTACHMENT_BYTES],
  ['application/pdf', 32 * 1024 * 1024],
  ['text/plain', 8 * 1024 * 1024],
  ['text/markdown', 8 * 1024 * 1024],
  ['text/csv', 8 * 1024 * 1024],
  ['application/json', 8 * 1024 * 1024],
  ['application/rtf', 8 * 1024 * 1024],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 32 * 1024 * 1024],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 32 * 1024 * 1024],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 32 * 1024 * 1024],
  ['application/msword', 32 * 1024 * 1024],
  ['application/vnd.ms-excel', 32 * 1024 * 1024],
  ['application/vnd.ms-powerpoint', 32 * 1024 * 1024],
  ['application/zip', MAX_ATTACHMENT_BYTES],
  ['application/gzip', MAX_ATTACHMENT_BYTES],
  ['application/x-tar', MAX_ATTACHMENT_BYTES],
  ['application/x-7z-compressed', MAX_ATTACHMENT_BYTES],
])

function attachmentError(code) {
  return Object.assign(new Error(code), { code })
}

function normalizeAttachmentImport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.name !== 'string' || input.name.length > 4096
      || typeof input.mimeType !== 'string' || input.mimeType.length > 128) {
    throw attachmentError('LOCAL_ATTACHMENT_INPUT_INVALID')
  }
  const declaredMimeType = input.mimeType.split(';', 1)[0].trim().toLowerCase()
  const mimeType = declaredMimeType === 'image/jpg' ? 'image/jpeg' : declaredMimeType
  const limit = ATTACHMENT_LIMITS.get(mimeType)
  if (!limit) {
    throw attachmentError('LOCAL_ATTACHMENT_TYPE_UNSUPPORTED')
  }
  const bytes = input.bytes
  if (!ArrayBuffer.isView(bytes)
      || Object.prototype.toString.call(bytes) !== '[object Uint8Array]'
      || bytes.byteLength <= 0) {
    throw attachmentError('LOCAL_ATTACHMENT_BYTES_INVALID')
  }
  if (bytes.byteLength > limit) {
    throw attachmentError('LOCAL_ATTACHMENT_TOO_LARGE')
  }
  return {
    name: input.name,
    mimeType,
    bytes: Uint8Array.from(bytes),
  }
}

const isLocalDocument = location.protocol === 'file:'
const isConsultation = location.hash === '#/consult'
const desktopApi = {
  isDesktop: true,
  localOnly: true,
  platform: process.platform,
}

const subscribe = (channel, callback) => {
  const listener = (_event, value) => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
if (isLocalDocument) desktopApi.clipboard = Object.freeze({
  writeText: text => {
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) {
      return Promise.reject(new Error('LOCAL_CLIPBOARD_TEXT_INVALID'))
    }
    return ipcRenderer.invoke('local-clipboard:write-text', text)
  },
})
if (isLocalDocument) desktopApi.consultation = Object.freeze(isConsultation ? {
  get: () => ipcRenderer.invoke('consultation:get'),
  setPermission: input => ipcRenderer.invoke('consultation:permission-set', input),
  agentModels: Object.freeze({
    get: input => ipcRenderer.invoke('consultation:models-get', input),
    set: input => ipcRenderer.invoke('consultation:models-set', input),
  }),
  ready: () => ipcRenderer.invoke('consultation:ready'),
  send: input => ipcRenderer.invoke('consultation:send', input),
  enqueue: input => ipcRenderer.invoke('consultation:enqueue', input),
  cancelFollowup: (id, restoreDraft = false) => ipcRenderer.invoke('consultation:cancel-followup', { id, restoreDraft }),
  steer: (runId, text) => ipcRenderer.invoke('consultation:steer', { runId, text }),
  stop: () => ipcRenderer.invoke('consultation:stop'),
  selectSession: id => ipcRenderer.invoke('consultation:session', id),
  newSession: () => ipcRenderer.invoke('consultation:new'),
  pin: value => ipcRenderer.invoke('consultation:pin', value),
  close: () => ipcRenderer.invoke('consultation:close'),
  clearContext: () => ipcRenderer.invoke('consultation:context', false),
  reference: id => ipcRenderer.invoke('consultation:reference', id),
  openMain: () => ipcRenderer.invoke('consultation:open-main'),
  attachments: Object.freeze({
    importAttachment: (groupId, file) => ipcRenderer.invoke('consultation:attachment-import', { groupId, file: normalizeAttachmentImport(file) }),
    pickAttachments: groupId => ipcRenderer.invoke('consultation:attachment-pick', { groupId }),
    preview: id => ipcRenderer.invoke('consultation:attachment-preview', id),
    source: id => ipcRenderer.invoke('consultation:image-source', id),
    inspect: id => ipcRenderer.invoke('consultation:attachment-inspect', id),
    open: id => ipcRenderer.invoke('consultation:attachment-open', id),
    discard: ids => ipcRenderer.invoke('consultation:attachment-discard', ids),
  }),
  onChanged: callback => subscribe('consultation:changed', callback),
  onRunEvent: callback => subscribe('consultation:run-event', callback),
} : {
  open: input => ipcRenderer.invoke('consultation:open', input),
  onReference: callback => subscribe('consultation:reference-draft', callback),
})

if (isLocalDocument && !isConsultation) Object.assign(desktopApi, {
  mobileAccess: Object.freeze({
    status: () => ipcRenderer.invoke('veil-mobile:status'),
    configure: input => ipcRenderer.invoke('veil-mobile:configure', input),
    beginPairing: () => ipcRenderer.invoke('veil-mobile:pair'),
    revoke: id => ipcRenderer.invoke('veil-mobile:revoke', id),
  }),
  startup: Object.freeze({
    managed: process.argv.includes('--veil-startup-managed'),
    ready: () => ipcRenderer.invoke('local-startup:ready'),
  }),
  codexAccount: Object.freeze({
    get: () => ipcRenderer.invoke('local-codex:get'),
    refresh: () => ipcRenderer.invoke('local-codex:refresh'),
    setMode: mode => ipcRenderer.invoke('local-codex:set-mode', mode),
    setProxy: value => ipcRenderer.invoke('local-codex:set-proxy', value),
    selectRelay: () => ipcRenderer.invoke('local-codex:select-relay'),
    onChanged: callback => {
      const listener = (_event, value) => callback(value)
      ipcRenderer.on('local-codex:changed', listener)
      return () => ipcRenderer.removeListener('local-codex:changed', listener)
    },
  }),
  aiapiWallet: Object.freeze({
    get: () => ipcRenderer.invoke('local-aiapi-wallet:get'),
    refresh: () => ipcRenderer.invoke('local-aiapi-wallet:refresh'),
    saveKey: key => ipcRenderer.invoke('local-aiapi-wallet:save-key', key),
    removeKey: () => ipcRenderer.invoke('local-aiapi-wallet:remove-key'),
    open: () => ipcRenderer.invoke('local-aiapi-wallet:open'),
    connectAccount: () => ipcRenderer.invoke('local-aiapi-wallet:connect-account'),
    disconnectAccount: () => ipcRenderer.invoke('local-aiapi-wallet:disconnect-account'),
    onChanged: callback => {
      const listener = (_event, value) => callback(value)
      ipcRenderer.on('local-aiapi-wallet:changed', listener)
      return () => ipcRenderer.removeListener('local-aiapi-wallet:changed', listener)
    },
  }),
  deepSeekAccount: Object.freeze({
    get: () => ipcRenderer.invoke('local-deepseek-account:get'),
    refresh: () => ipcRenderer.invoke('local-deepseek-account:refresh'),
    saveKey: key => ipcRenderer.invoke('local-deepseek-account:save-key', key),
    removeKey: () => ipcRenderer.invoke('local-deepseek-account:remove-key'),
    openUsage: () => ipcRenderer.invoke('local-deepseek-account:open-usage'),
  }),
  personalMemory: Object.freeze({
    get: () => ipcRenderer.invoke('personal-memory:get'),
    catalog: () => ipcRenderer.invoke('personal-memory:catalog'),
    save: input => ipcRenderer.invoke('personal-memory:save', input),
    run: () => ipcRenderer.invoke('personal-memory:run'),
    openFolder: () => ipcRenderer.invoke('personal-memory:open-folder'),
  }),
  localWorkspace: Object.freeze({
    conversationFolders: Object.freeze({
      get: () => ipcRenderer.invoke('local-workspace:folders-get'),
      save: input => ipcRenderer.invoke('local-workspace:folders-save', input),
      remove: id => ipcRenderer.invoke('local-workspace:folders-remove', id),
      move: input => ipcRenderer.invoke('local-workspace:folders-move', input),
    }),
    get: () => ipcRenderer.invoke('local-workspace:get'),
    listHandoffs: () => ipcRenderer.invoke('local-workspace:list-handoffs'),
    searchHistory: input => ipcRenderer.invoke('local-workspace:search-history', input),
    getHistorySettings: groupId => ipcRenderer.invoke('local-workspace:get-history-settings', groupId),
    saveHistorySettings: input => ipcRenderer.invoke('local-workspace:save-history-settings', input),
    saveHandoff: card => ipcRenderer.invoke('local-workspace:save-handoff', card),
    refreshAgents: () => ipcRenderer.invoke('local-workspace:refresh-agents'),
    createGroup: input => ipcRenderer.invoke('local-workspace:create-group', input),
    updateGroup: (groupId, input) => ipcRenderer.invoke('local-workspace:update-group', groupId, input),
    deleteGroup: groupId => ipcRenderer.invoke('local-workspace:delete-group', groupId),
    deleteMessage: (groupId, messageId) => ipcRenderer.invoke('local-workspace:delete-message', groupId, messageId),
    send: input => ipcRenderer.invoke('local-workspace:send', input),
    enqueue: (input, runId) => ipcRenderer.invoke('local-workspace:enqueue', input, runId),
    cancelFollowup: (groupId, id) => ipcRenderer.invoke('local-workspace:cancel-followup', groupId, id),
    steer: (groupId, runId, text) => ipcRenderer.invoke('local-workspace:steer', groupId, runId, text),
    stop: (groupId, runId) => ipcRenderer.invoke('local-workspace:stop', groupId, runId),
    controlAgent: (groupId, runId, kind, action, replacementKind = '') => ipcRenderer.invoke(
      'local-workspace:control-agent', groupId, runId, kind, action, replacementKind,
    ),
    decideHumanGate: (gateId, decision) => ipcRenderer.invoke(
      'local-workspace:decide-human-gate', gateId, decision,
    ),
    pickDirectory: () => ipcRenderer.invoke('local-workspace:pick-directory'),
    defaultDirectory: () => ipcRenderer.invoke('local-workspace:default-directory'),
    onChanged: callback => {
      const listener = (_event, snapshot) => callback(snapshot)
      ipcRenderer.on('local-workspace:changed', listener)
      return () => ipcRenderer.removeListener('local-workspace:changed', listener)
    },
    onRunFinished: callback => {
      const listener = (_event, result) => callback(result)
      ipcRenderer.on('local-workspace:run-finished', listener)
      return () => ipcRenderer.removeListener('local-workspace:run-finished', listener)
    },
    onRunEvent: callback => {
      const listener = (_event, event) => callback(event)
      ipcRenderer.on('local-workspace:run-event', listener)
      return () => ipcRenderer.removeListener('local-workspace:run-event', listener)
    },
    onOpenGroup: callback => {
      const listener = (_event, request) => callback(request)
      ipcRenderer.on('local-workspace:open-group', listener)
      return () => ipcRenderer.removeListener('local-workspace:open-group', listener)
    },
  }),
  codexDesktop: Object.freeze({
    list: () => ipcRenderer.invoke('local-codex-desktop:list'),
    link: (runtimeId, threadId) => ipcRenderer.invoke('local-codex-desktop:link', runtimeId, threadId),
    refresh: groupId => ipcRenderer.invoke('local-codex-desktop:refresh', groupId),
    status: groupId => ipcRenderer.invoke('local-codex-desktop:status', groupId),
    earlier: groupId => ipcRenderer.invoke('local-codex-desktop:earlier', groupId),
    continueWithRelay: groupId => ipcRenderer.invoke('local-codex-desktop:continue-relay', groupId),
  }),
  harnessSessions: Object.freeze({
    showNative: rect => ipcRenderer.invoke('harness-native:show', rect),
    nativeStatus: () => ipcRenderer.invoke('harness-native:status'),
    resizeNative: rect => ipcRenderer.invoke('harness-native:resize', rect),
    hideNative: () => ipcRenderer.invoke('harness-native:hide'),
    suspendNative: () => ipcRenderer.invoke('harness-native:suspend'),
    appendQuote: text => ipcRenderer.invoke('harness-native:quote', text),
    setRemoved: (runtimeId, sessionId, removed) => ipcRenderer.invoke('local-harness-sessions:set-removed', runtimeId, sessionId, removed),
    list: () => ipcRenderer.invoke('local-harness-sessions:list'),
    link: (runtimeId, sessionId) => ipcRenderer.invoke('local-harness-sessions:link', runtimeId, sessionId),
    refresh: groupId => ipcRenderer.invoke('local-harness-sessions:refresh', groupId),
  }),
  sharedSsh: Object.freeze({
    list: () => ipcRenderer.invoke('shared-ssh:list'),
    save: input => ipcRenderer.invoke('shared-ssh:save', input),
    remove: id => ipcRenderer.invoke('shared-ssh:remove', id),
    query: (id, action) => ipcRenderer.invoke('shared-ssh:query', id, action),
  }),
  sftp: Object.freeze({
    open: id => ipcRenderer.invoke('sftp:open', id),
    list: (id, directory, offset = 0) => ipcRenderer.invoke('sftp:list', id, directory, offset),
    preview: (id, file) => ipcRenderer.invoke('sftp:preview', id, file),
    upload: (id, directory) => ipcRenderer.invoke('sftp:upload', id, directory),
    drop: (id, directory, files) => {
      try {
        if (!Array.isArray(files) || !files.length || files.length > 50) throw new Error('SFTP_INVALID')
        const paths = files.map(file => webUtils.getPathForFile(file))
        if (paths.some(value => !value)) throw new Error('SFTP_INVALID')
        return ipcRenderer.invoke('sftp:drop', id, directory, paths)
      } catch { return Promise.reject(new Error('SFTP_INVALID')) }
    },
    download: (id, file) => ipcRenderer.invoke('sftp:download', id, file),
    transfers: id => ipcRenderer.invoke('sftp:transfers', id),
    cancel: (id, taskId) => ipcRenderer.invoke('sftp:cancel', id, taskId),
    retry: (id, taskId) => ipcRenderer.invoke('sftp:retry', id, taskId),
    mkdir: (id, directory, name) => ipcRenderer.invoke('sftp:mkdir', id, directory, name),
    rename: (id, file, name) => ipcRenderer.invoke('sftp:rename', id, file, name),
    remove: (id, file) => ipcRenderer.invoke('sftp:remove', id, file),
    close: id => ipcRenderer.invoke('sftp:close', id),
    onEvent: callback => subscribe('sftp:event', callback),
  }),
  sshTerminal: Object.freeze({
    list: () => ipcRenderer.invoke('ssh-terminal:list'),
    create: id => ipcRenderer.invoke('ssh-terminal:create', id),
    start: (id, cols, rows) => ipcRenderer.invoke('ssh-terminal:start', id, cols, rows),
    input: (id, data) => ipcRenderer.invoke('ssh-terminal:input', id, data),
    resize: (id, cols, rows) => ipcRenderer.invoke('ssh-terminal:resize', id, cols, rows),
    acknowledge: (id, seq) => ipcRenderer.invoke('ssh-terminal:acknowledge', id, seq),
    close: id => ipcRenderer.invoke('ssh-terminal:close', id),
    onEvent: callback => subscribe('ssh-terminal:event', callback),
  }),
  localOutcome: Object.freeze({
    recordAdoption: input => ipcRenderer.invoke('local-outcome:record-adoption', input),
  }),
  localArtifacts: Object.freeze({
    exportArtifact: (groupId, artifactId) => ipcRenderer.invoke('local-workspace:get', {
      kind: 'artifact-workbench', operation: 'export', groupId, artifactId,
    }),
    revertChange: (groupId, artifactId, filename) => ipcRenderer.invoke('local-workspace:revert-change', groupId, artifactId, filename),
    listArtifacts: groupId => ipcRenderer.invoke('local-workspace:get', {
      kind: 'artifact-workbench', operation: 'list', groupId,
    }),
    previewArtifact: (groupId, artifactId) => ipcRenderer.invoke('local-workspace:get', {
      kind: 'artifact-workbench', operation: 'preview', groupId, artifactId,
    }),
  }),
  localDelivery: Object.freeze({
    save: input => ipcRenderer.invoke('local-delivery:save', input),
    review: input => ipcRenderer.invoke('local-delivery:review', input),
    revise: input => ipcRenderer.invoke('local-delivery:revise', input),
    reuse: input => ipcRenderer.invoke('local-delivery:reuse', input),
    export: input => ipcRenderer.invoke('local-delivery:export', input),
  }),
  workBuddy: Object.freeze({
    settings: () => ipcRenderer.invoke('local-workbuddy:settings'),
    setModel: modelId => ipcRenderer.invoke('local-workbuddy:set-model', modelId),
  }),
  notificationPreferences: Object.freeze({
    get: () => ipcRenderer.invoke('notification-preferences:get'),
    save: input => ipcRenderer.invoke('notification-preferences:save', input),
  }),
  agentModels: Object.freeze({
    get: input => ipcRenderer.invoke('local-agent-models:get', input),
    set: input => ipcRenderer.invoke('local-agent-models:set', input),
  }),
  workPreferences: Object.freeze({
    get: () => ipcRenderer.invoke('local-work-preferences:get'),
    save: input => ipcRenderer.invoke('local-work-preferences:save', input),
  }),
  agentInstaller: Object.freeze({
    catalog: () => ipcRenderer.invoke('local-agent-installer:catalog'),
    skills: kind => ipcRenderer.invoke('local-agent-installer:skills', kind),
    state: () => ipcRenderer.invoke('local-agent-installer:state'),
    start: kind => ipcRenderer.invoke('local-agent-installer:start', kind),
    cancel: taskId => ipcRenderer.invoke('local-agent-installer:cancel', taskId),
    setSidebarVisibility: (kind, visible) => ipcRenderer.invoke(
      'local-agent-installer:set-sidebar-visibility', kind, visible,
    ),
    onChanged: callback => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('local-agent-installer:changed', listener)
      return () => ipcRenderer.removeListener('local-agent-installer:changed', listener)
    },
  }),
  localSkillTrust: Object.freeze({
    list: () => ipcRenderer.invoke('local-skill-trust:list'),
    revoke: bindingId => ipcRenderer.invoke('local-skill-trust:revoke', bindingId),
  }),
  customAgent: Object.freeze({
    create: input => ipcRenderer.invoke('local-custom-agent:create', input),
    delete: kind => ipcRenderer.invoke('local-custom-agent:delete', kind),
  }),
  localAgentConnector: Object.freeze({
    list: () => ipcRenderer.invoke('local-agent-connector:list'),
    packages: () => ipcRenderer.invoke('local-agent-connector:packages'),
    import: () => ipcRenderer.invoke('local-agent-connector:import'),
    inspect: packageId => ipcRenderer.invoke('local-agent-connector:inspect', packageId),
    audit: packageId => ipcRenderer.invoke('local-agent-connector:audit', packageId),
    approve: packageId => ipcRenderer.invoke('local-agent-connector:approve', packageId),
    install: packageId => ipcRenderer.invoke('local-agent-connector:install', packageId),
    configure: input => ipcRenderer.invoke('local-agent-connector:configure', input),
    test: instanceId => ipcRenderer.invoke('local-agent-connector:test', instanceId),
    disable: packageId => ipcRenderer.invoke('local-agent-connector:disable', packageId),
    revoke: packageId => ipcRenderer.invoke('local-agent-connector:revoke', packageId),
    upgrade: packageId => ipcRenderer.invoke('local-agent-connector:upgrade', packageId),
    remove: packageId => ipcRenderer.invoke('local-agent-connector:remove', packageId),
    delete: instanceId => ipcRenderer.invoke('local-agent-connector:delete', instanceId),
  }),
  localAttachments: Object.freeze({
    pickAttachments: remainingCapacity => ipcRenderer.invoke(
      'local-attachments:pick', remainingCapacity,
    ),
    importAttachment: input => ipcRenderer.invoke(
      'local-attachments:import', normalizeAttachmentImport(input),
    ),
    preview: id => ipcRenderer.invoke('local-attachments:preview', id),
    open: id => ipcRenderer.invoke('local-attachments:open', id),
    inspect: id => ipcRenderer.invoke('local-attachments:inspect', id),
    discard: ids => ipcRenderer.invoke('local-attachments:discard', ids),
  }),
  localKnowledgeBase: Object.freeze({
    status: kind => (kind ? ipcRenderer.invoke('local-knowledge-base:status', kind) : ipcRenderer.invoke('local-knowledge-base:status')),
    openGuide: (kind, action) => ipcRenderer.invoke('local-knowledge-base:open-guide', kind, action),
    pickObsidianVault: () => ipcRenderer.invoke('local-knowledge-base:pick-obsidian-vault'),
  }),
  localKnowledgeConnector: Object.freeze({
    authorize: connectorId => ipcRenderer.invoke(
      'local-knowledge-connector:authorize', connectorId,
    ),
    revoke: instanceId => ipcRenderer.invoke('local-knowledge-connector:revoke', instanceId),
    list: () => ipcRenderer.invoke('local-knowledge-connector:list'),
    probe: instanceId => ipcRenderer.invoke('local-knowledge-connector:probe', instanceId),
    search: (instanceId, input) => ipcRenderer.invoke(
      'local-knowledge-connector:search', instanceId, input,
    ),
    fetch: (instanceId, input) => ipcRenderer.invoke(
      'local-knowledge-connector:fetch', instanceId, input,
    ),
    snapshot: (instanceId, input) => ipcRenderer.invoke(
      'local-knowledge-connector:snapshot', instanceId, input,
    ),
    citation: (instanceId, input) => ipcRenderer.invoke(
      'local-knowledge-connector:citation', instanceId, input,
    ),
    select: (instanceId, input) => ipcRenderer.invoke(
      'local-knowledge-connector:select', instanceId, input,
    ),
  }),
})

contextBridge.exposeInMainWorld('veilDesktop', Object.freeze(desktopApi))
