const electron = require('electron')
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, protocol, shell } = electron
const fs = require('node:fs')
const path = require('node:path')
// A branded development executable still loads Electron's default app. Electron
// otherwise treats its renamed executable as packaged and resolves assets wrongly.
if (process.defaultApp && app.isPackaged) Object.defineProperty(app, 'isPackaged', { value: false })
const WINDOWS_APP_USER_MODEL_ID = 'com.rydersun.veil'
if (process.platform === 'win32') app.setAppUserModelId?.(WINDOWS_APP_USER_MODEL_ID)
// Adopt the previous local profile before opening Chromium or secure stores.
if (app.isPackaged && !app.commandLine?.hasSwitch?.('user-data-dir')) {
  app.setPath('userData', require('./product-data-migration.cjs').resolveUserDataDirectory(app.getPath('appData')))
}
require('./shell/graphics-preferences.cjs').applyGraphicsPreferences(app)
const { redactSecrets } = require('./security/secret-redaction.cjs')
const { AttachmentStore } = require('./attachments/attachment-store.cjs')
const { ContentBlobStore } = require('./attachments/content-blob-store.cjs')
const { ContextPackStore } = require('./collaboration/context-pack-store.cjs')
const { OutcomeStore } = require('./collaboration/outcome-store.cjs')
const FROZEN_AGENT_FIT_MATRIX = require('./evaluations/data/agent-fit-matrix.v1.json')
const {
  MEDIA_SCHEME,
  attachmentIdsFromSnapshot,
  createAttachmentService,
  persistedAttachmentReferences,
} = require('./attachments/attachment-service.cjs')
const {
  captureAgentOutputState,
  captureAgentOutcomeDescriptors,
  captureArtifactOutputState,
  importAgentOutputs,
} = require('./agents/agent-output-importer.cjs')
const {
  detectAgents,
  imageAttachmentLimit,
  runAgent,
  shutdownAcpSessionRuntime,
  shutdownCodexAppServers,
} = require('./agents/cli/cli-adapters.cjs')
const { AgentInstaller } = require('./agents/installer/agent-installer.cjs')
const { networkEnvironment } = require('./agents/cli/cli-network-environment.cjs')
const { AgentConnectorInstanceStore } = require('./agents/connectors/agent-connector-instance-store.cjs')
const { LocalAgentConnectors } = require('./agents/connectors/agent-connector-local.cjs')
const { AgentConnectorPackageStore } = require('./agents/connectors/agent-connector-package-store.cjs')
const { CloudAgentOperationStore } = require('./agents/cloud/cloud-agent-operation-store.cjs')
const { SharedSshServers } = require('./servers/shared-ssh-servers.cjs')
const {
  CloudAgentRuntime,
  createCloudAgentStartRetry = ({ runtime }) => Object.freeze({
    start: () => Promise.resolve().then(() => runtime.start()).then(() => true, () => false),
    cancel() {},
  }),
} = require('./agents/cloud/cloud-agent-runtime.cjs')
const { ChannelInboxStore } = require('./channels/channel-inbox-store.cjs')
const { ChannelIngressRuntime } = require('./channels/channel-ingress-runtime.cjs')
const { CustomAgentStore } = require('./agents/custom-agent-store.cjs')
const {
  nativeCredentialEnvironment,
  resolveNativeOpenClawRuntime,
  resolveNativeCredentialState,
  resolveNativeShellEnvironment,
} = require('./agents/local-agent-readiness.cjs')
const { LocalWorkspace } = require('./workspace/local-workspace.cjs')
const { VeilMobileService } = require('./remote/mobile-service.cjs')
const { registerDesktopIpc } = require('./shell/main-ipc.cjs')
const { registerClipboardIpc } = require('./shell/clipboard-ipc.cjs')
const { CodexAccountService, nativeProfile } = require('./agents/codex-account-service.cjs')
const { CodexDesktopSessions, discoverRuntimes } = require('./agents/codex-desktop-sessions.cjs')
const { CodexRelaySync } = require('./agents/codex-relay-sync.cjs')
const { HarnessWebSessions } = require('./agents/harness-web-sessions.cjs')
const { AiapiWalletService } = require('./agents/aiapi-wallet-service.cjs')
const { AiapiAccountSession } = require('./agents/aiapi-account-session.cjs')
const { DeepSeekAccountService } = require('./agents/deepseek-account-service.cjs')
const { AgentModelService } = require('./agents/agent-model-service.cjs')
const { HermesLocalRuntime } = require('./agents/hermes-local-runtime.cjs')
const hermesLocalRuntime = new HermesLocalRuntime()
const { readNativeModels, readWorkBuddyModels, SUPPORTED_KINDS } = require('./agents/native-model-catalog.cjs')
const { workBuddyEnvironment, workBuddySettings } = require('./agents/cli/workbuddy-runtime.cjs')
const {
  isAllowedExternalUrl,
  isAllowedLocalNavigation: isAllowedLocalNavigationForPaths,
  isTrustedLocalRenderer,
  isTrustedLocalWebContents: isTrustedLocalWebContentsForPath,
} = require('./shell/main-renderer-security.cjs')
const { createRunNotificationCoordinator } = require('./shell/main-run-notifications.cjs')
const { normalizeRunEvent } = require('./runs/run-harness.cjs')
const { RunLedger } = require('./runs/run-ledger.cjs')
const { HarnessHistorySync, syncDiagnostic } = require('./agents/harness-history-sync.cjs')
const { HarnessNativeLauncher } = require('./shell/harness-native-launch.cjs')
const harnessNativeLauncher = new HarnessNativeLauncher()
const { LocalSkillCatalog } = require('./skills/local-skill-catalog.cjs')
const { LocalSkillSnapshotSelections } = require('./skills/local-skill-snapshot-selections.cjs')
const { LocalSkillSnapshotStore } = require('./skills/local-skill-snapshot.cjs')
const { LocalSkillTrustStore } = require('./skills/local-skill-trust-store.cjs')
const { KnowledgeBaseStore } = require('./knowledge/knowledge-base-store.cjs')
const {
  knowledgeBaseSelectionHint,
  knowledgeBaseGuideUrl,
  resolveKnowledgeBaseSources,
} = require('./knowledge/local-knowledge-base.cjs')
const { LocalKnowledgeConnectors } = require('./knowledge/local-knowledge-connectors.cjs')
const { nativeOpenClawOptions } = require('./agents/cli/openclaw-runtime.cjs')
const { migrateLegacyProductData } = require('./product-data-migration.cjs')
const LOCAL_AGENT_KINDS = new Set([
  'codex', 'hermes', 'deepseek-harness', 'openclaw', 'workbuddy', 'zcode', 'pi', 'kimi', 'mimo', 'claude', 'gemini', 'opencode', 'qwen',
  'opencodereview',
])
const QUIT_CLEANUP_TIMEOUT_MS = 2500
const STARTUP_PREPARE_TIMEOUT_MS = 8000
const STARTUP_HANDOFF_TIMEOUT_MS = 20000
const STARTUP_READINESS_TIMEOUT_MS = 60000
// Cold starts use the same scene for packaged, shortcut and direct launches.
// An explicit opt-out remains available for isolated development/test sessions.
const NATIVE_STARTUP_ENABLED = process.platform === 'win32'
  && (app.isPackaged || process.env.VEIL_STARTUP_GATE !== '0')
let mainWindow = null
let consultationWindows = null

// Faults outside a request handler are written to a small private log in
// userData (secrets redacted, size-capped) instead of disappearing or
// taking the app down, so instability reports have evidence.
const recordMainProcessFault = require('./shell/main-diagnostics.cjs').createMainFaultRecorder(() => app.getPath('userData'))
process.on('unhandledRejection', reason => recordMainProcessFault('unhandledRejection', reason))
process.on('uncaughtException', error => recordMainProcessFault('uncaughtException', error))
let workspace = null
let personalMemory = null
let mobileService = null
let codexAccounts = null
let codexDesktopSessions = null
let codexRelaySync = null
let harnessSessions = null
let harnessHistorySync = null
let aiapiWallet = null
let deepSeekAccount = null
let agentModels = null
let workspaceChangedListener = null
let workspaceRunFinishedListener = null
let workspaceRunEventListener = null
let installer = null
let localAgentRefreshQueue = Promise.resolve()
let customAgentStore = null
let agentConnectors = null
let cloudAgentRuntime = null
let sharedSshServers = null
let sshTerminalService = null
let sftpService = null
let cloudAgentStartRetry = null
let channelIngressRuntime = null
let knowledgeBaseStore = null
let knowledgeConnectors = null
let knowledgeBaseStatusPromise = null
const knowledgeBaseSourcesCache = new Map()
let attachmentStore = null
let skillCatalog = null
let skillTrustStore = null
let shutdownStarted = false
let quitCleanup = null
let cachedAppIcon
let startupWindow = null
let startupReadyResolvers = []
let startupFallbackTimer = null
let startupPageReady = false
let startupLocaleOverride = null
let startupAnimationStarted = false
let startupAnimationFinished = false
let startupFadeTimer = null
let mainWindowReady = false
let mainContentReady = false
let mainContentReadyTimer = null

function runQuitCleanup(cleanups, timeoutMs = QUIT_CLEANUP_TIMEOUT_MS) {
  const tasks = cleanups.map((cleanup) => {
    try {
      return Promise.resolve(cleanup())
    } catch (error) {
      return Promise.reject(error)
    }
  })
  const pending = Promise.allSettled(tasks)
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (timedOut) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ timedOut })
    }
    pending.then(() => finish(false))
    timer = setTimeout(() => finish(true), timeoutMs)
  })
}

const attachments = createAttachmentService({
  getStore: () => attachmentStore,
  getSnapshot: () => workspace?.snapshot(),
  nativeImage: electron.nativeImage,
  openPath: filename => shell.openPath(filename),
})

protocol?.registerSchemesAsPrivileged?.([{
  scheme: MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
  },
}])

const lazySafeStorage = Object.freeze({
  isEncryptionAvailable: () => electron.safeStorage.isEncryptionAvailable(),
  encryptString: value => electron.safeStorage.encryptString(value),
  decryptString: value => electron.safeStorage.decryptString(value),
})

function frontendPath() {
  return app.isPackaged
    ? path.join(__dirname, '../frontend/index.html')
    : path.resolve(__dirname, '../../frontend/dist/index.html')
}

function startupPagePath() {
  return path.join(path.dirname(frontendPath()), 'startup.html')
}

function shouldShowStartupWindow() {
  return NATIVE_STARTUP_ENABLED
}

function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindowReady) return false
  mainWindow.setSkipTaskbar?.(false)
  mainWindow.webContents.setBackgroundThrottling?.(true)
  mainWindow.show()
  closeStartupWindow()
  for (const resolve of startupReadyResolvers.splice(0)) resolve(true)
  return true
}

function showStartupWaitingState() {
  if (!startupWindow || startupWindow.webContents.isDestroyed()) return
  startupWindow.webContents.executeJavaScript(
    'window.__CO_WORKER_STARTUP__?.showWaiting()',
  ).catch(() => {})
}

function applyStartupLocale(current = startupWindow) {
  const locale = startupLocaleOverride
  if (!startupPageReady || !current || current.webContents.isDestroyed()
      || startupWindow !== current || (locale !== 'zh' && locale !== 'en')) return
  const setLocaleScript = locale === 'zh'
    ? "window.__CO_WORKER_STARTUP__?.setLocale('zh')"
    : "window.__CO_WORKER_STARTUP__?.setLocale('en')"
  current.webContents.executeJavaScript(setLocaleScript).catch(() => {})
}

function syncStartupLocaleFromApp(current) {
  const splash = startupWindow
  if (!splash || splash.webContents.isDestroyed() || current.isDestroyed()) return
  current.webContents.executeJavaScript(
    "window.localStorage.getItem('veil-locale') || window.localStorage.getItem('meldwork-locale')",
  ).then(locale => {
    if ((locale !== 'zh' && locale !== 'en') || startupWindow !== splash || splash.webContents.isDestroyed()) return
    startupLocaleOverride = locale
    applyStartupLocale(splash)
  }).catch(() => {})
}

function handoffMainWindow() {
  if (!mainWindowReady || !mainContentReady || !mainWindow || mainWindow.isDestroyed()) return
  const current = startupWindow
  if (!current || current.webContents.isDestroyed()) {
    revealMainWindow()
    return
  }
  if (startupFadeTimer) return
  // Both renderers share one native window. A transparent view lets Chromium
  // composite the original scene directly over the already painted workspace.
  const finish = () => {
    if (startupWindow !== current) return
    revealMainWindow()
  }
  startupFadeTimer = setTimeout(finish, 750)
  current.webContents.executeJavaScript('window.__CO_WORKER_STARTUP__?.leave()').then(finish, finish)
}

function finishStartupAnimation() {
  if (startupAnimationFinished) return
  startupAnimationFinished = true
  if (startupFallbackTimer) clearTimeout(startupFallbackTimer)
  startupFallbackTimer = null
  if (mainWindowReady && mainContentReady) handoffMainWindow()
  else {
    if (startupWindow && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show()
    showStartupWaitingState()
  }
}

function failStartupPage() {
  startupAnimationFinished = true
  closeStartupWindow()
  if (mainWindowReady && mainContentReady) revealMainWindow()
}

function startStartupAnimation(current) {
  if (startupAnimationStarted || startupAnimationFinished
      || !current || current.webContents.isDestroyed() || startupWindow !== current) return
  startupAnimationStarted = true
  if (startupFallbackTimer) clearTimeout(startupFallbackTimer)
  startupFallbackTimer = setTimeout(finishStartupAnimation, STARTUP_HANDOFF_TIMEOUT_MS)
  startupFallbackTimer.unref?.()

  mainWindow.setSkipTaskbar?.(false)
  mainWindow.show()
  current.webContents.focus?.()
  current.webContents.executeJavaScript(
    'window.__CO_WORKER_STARTUP__?.completed',
  ).then(finishStartupAnimation).catch(finishStartupAnimation)
  current.webContents.executeJavaScript(
    'window.__CO_WORKER_STARTUP__?.start()',
  ).then(started => {
    if (started !== true) finishStartupAnimation()
  }).catch(finishStartupAnimation)
}

function closeStartupWindow() {
  if (startupFadeTimer) clearTimeout(startupFadeTimer)
  startupFadeTimer = null
  if (startupFallbackTimer) clearTimeout(startupFallbackTimer)
  startupFallbackTimer = null
  const current = startupWindow
  startupWindow = null
  startupPageReady = false
  if (!current) return
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(current)
  if (!current.webContents.isDestroyed()) current.webContents.close()
}

function createStartupWindow() {
  if (!shouldShowStartupWindow() || startupWindow) return null
  startupPageReady = false
  const current = new electron.WebContentsView({
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })
  startupWindow = current
  const host = mainWindow
  current.setBackgroundColor('#00000000')
  const resize = () => {
    if (host.isDestroyed() || startupWindow !== current) return
    const [width, height] = host.getContentSize()
    current.setBounds({ x: 0, y: 0, width, height })
  }
  host.contentView.addChildView(current)
  resize()
  host.on('resize', resize)
  current.webContents.on('destroyed', () => host.removeListener('resize', resize))
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const name of ['will-navigate', 'will-redirect']) {
    current.webContents.on(name, (event, url) => {
      if (url !== require('node:url').pathToFileURL(startupPagePath()).href) event.preventDefault()
    })
  }
  current.webContents.session.setPermissionCheckHandler?.(() => false)
  current.webContents.session.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false))
  current.webContents.on('render-process-gone', failStartupPage)
  current.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) failStartupPage()
  })
  current.webContents.on('did-finish-load', () => {
    if (current.webContents.isDestroyed() || startupWindow !== current || startupPageReady) return
    startupPageReady = true
    applyStartupLocale(current)
    startupFallbackTimer = setTimeout(() => {
      if (startupAnimationStarted || startupWindow !== current) return
      finishStartupAnimation()
    }, STARTUP_PREPARE_TIMEOUT_MS)
    startupFallbackTimer.unref?.()
    current.webContents.executeJavaScript(
      'window.__CO_WORKER_STARTUP__?.prepare()',
    ).then(prepared => {
      if (current.webContents.isDestroyed() || startupWindow !== current || startupAnimationFinished) return
      if (prepared === true) startStartupAnimation(current)
      else finishStartupAnimation()
    }).catch(failStartupPage)
  })
  current.webContents.loadFile(startupPagePath()).catch(failStartupPage)
  return current
}

function offlinePath() {
  return path.join(__dirname, 'offline.html')
}

function appIconPath() {
  const iconFilename = process.platform === 'win32'
    ? 'veil-taskbar.ico'
    : 'veil-app.png'
  return app.isPackaged
    ? path.join(__dirname, `../frontend/logos/${iconFilename}`)
    : path.resolve(__dirname, `../../frontend/public/logos/${iconFilename}`)
}

function appIconImage() {
  if (cachedAppIcon !== undefined) return cachedAppIcon
  try {
    const image = electron.nativeImage.createFromPath(appIconPath())
    cachedAppIcon = image?.isEmpty?.() === false ? image : null
  } catch {
    cachedAppIcon = null
  }
  return cachedAppIcon
}

function isLocalAgentKind(kind) {
  return LOCAL_AGENT_KINDS.has(kind)
    || customAgentStore?.has(kind) === true
    || agentConnectors?.has(kind) === true
}

function loadFrontend() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.loadFile(frontendPath(), { hash: '/chat' }).catch(() => showOfflinePage('FRONTEND_LOAD_FAILED'))
}

function showOfflinePage(errorCode) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  return mainWindow.loadFile(offlinePath(), {
    query: { code: String(errorCode) },
  }).catch(() => {})
}

function isTrustedLocalWebContents(webContents, expectedFrontendPath = frontendPath()) {
  return isTrustedLocalWebContentsForPath(webContents, expectedFrontendPath)
}

function requireDesktopRenderer(event) {
  if (!isTrustedLocalRenderer(event, mainWindow?.webContents, frontendPath())) {
    throw new Error('DESKTOP_CLIENT_ACCESS_DENIED')
  }
}

function registerTrustedHandle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    requireDesktopRenderer(event)
    if (shutdownStarted) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    return handler(...args)
  })
}

function isAllowedLocalNavigation(value, allowedPaths = [frontendPath(), offlinePath()]) {
  return isAllowedLocalNavigationForPaths(value, allowedPaths)
}

function openExternalUrl(value) {
  if (!isAllowedExternalUrl(value)) return false
  Promise.resolve(shell.openExternal(value)).catch(() => {})
  return true
}

async function nativeShellEnvironment(options = {}) {
  const home = app.getPath('home')
  const resolved = await resolveNativeShellEnvironment({ home, refresh: options.refresh === true })
  return {
    ...resolved,
    env: { ...process.env, ...resolved.env },
    home,
  }
}

async function detectLocalAgents() {
  const shellEnvironment = await nativeShellEnvironment()
  return detectAgents({ env: shellEnvironment.env, home: shellEnvironment.home })
}

function registerMobileIpc() {
  registerTrustedHandle('veil-mobile:status', () => mobileService.desktopStatus())
  registerTrustedHandle('veil-mobile:configure', input => mobileService.configure(input))
  registerTrustedHandle('veil-mobile:pair', () => mobileService.beginPairing())
  registerTrustedHandle('veil-mobile:revoke', id => mobileService.revoke(id))
}

function workspaceStoragePath(userData = app.getPath('userData')) {
  return path.join(userData, 'veil-workspace.json')
}

const workspaceTransport = require('./shell/workspace-snapshot-transport.cjs').createSnapshotTransport(snapshot => {
  if (mainWindow && !mainWindow.isDestroyed() && isTrustedLocalWebContents(mainWindow.webContents)) mainWindow.webContents.send('local-workspace:changed', snapshot)
})
function notifyWorkspaceChanged(snapshot) {
  personalMemory?.schedule()
  consultationWindows?.broadcast(snapshot)
  for (const run of snapshot?.runs || []) {
    if (run.groupId && run.runId) agentModels?.capture(run.groupId, run.runId)
  }
  if (mainWindow && !mainWindow.isDestroyed()
      && isTrustedLocalWebContents(mainWindow.webContents)) {
    workspaceTransport.push(snapshot)
  }
}

function rememberKnowledgeBaseSources(sources) {
  for (const source of Array.isArray(sources) ? sources : []) {
    const kind = String(source?.kind || '')
    if (kind) knowledgeBaseSourcesCache.set(kind, source)
  }
  return sources
}

async function loadKnowledgeBaseSources(kind = '') {
  const selectedKind = String(kind || '').trim()
  if (knowledgeBaseStatusPromise) {
    const shared = await knowledgeBaseStatusPromise
    if (!selectedKind || shared.some(source => source?.kind === selectedKind)) return shared
  }
  const request = resolveKnowledgeBaseSources({
    store: knowledgeBaseStore,
    home: app.getPath('home'),
    kind: selectedKind,
  }).then(rememberKnowledgeBaseSources)
  knowledgeBaseStatusPromise = request
  try {
    return await request
  } finally {
    if (knowledgeBaseStatusPromise === request) knowledgeBaseStatusPromise = null
  }
}

async function validateKnowledgeBaseSelections(targetKinds, selections) {
  const targets = [...new Set((Array.isArray(targetKinds) ? targetKinds : [])
    .map(kind => String(kind || ''))
    .filter(isLocalAgentKind))]
  const requested = Array.isArray(selections) ? selections : []
  if (!requested.length) return []
  if (!targets.length) throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
  const genericKinds = [...new Set(requested
    .filter(source => !source?.selectionId)
    .map(source => String(source?.kind || '')))]
  if (genericKinds.some(kind => !knowledgeBaseSourcesCache.has(kind))) {
    await loadKnowledgeBaseSources()
  }
  return Promise.all(requested.map(async (selection) => {
    const selectionTargets = [...new Set((Array.isArray(selection?.targetKinds) ? selection.targetKinds : [])
      .map(kind => String(kind || ''))
      .filter(kind => targets.includes(kind)))]
    if (!selectionTargets.length
        || selectionTargets.length !== new Set(selection?.targetKinds || []).size) {
      throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
    }
    const selectionId = String(selection?.selectionId || '')
    if (selectionId) {
      const keys = Reflect.ownKeys(selection || {})
      if (!knowledgeConnectors
          || keys.some(key => !['kind', 'selectionId', 'targetKinds'].includes(key))) {
        throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
      }
      try {
        const preparedSource = await knowledgeConnectors.prepareSelection(selectionId)
        if (String(selection?.kind || '') !== preparedSource.kind) {
          throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
        }
        return knowledgeConnectors.runtimeHint(selectionTargets, preparedSource)
      } catch {
        throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
      }
    }
    const hint = knowledgeBaseSelectionHint(
      knowledgeBaseSourcesCache.get(String(selection?.kind || '')),
      selectionTargets,
    )
    if (!hint) throw new Error('LOCAL_KNOWLEDGE_BASE_SELECTION_INVALID')
    return hint
  }))
}

async function runCoreAgent(agent, prompt, workdir, options = {}) {
  if (!options.metadataOnly && sharedSshServers?.profiles.some(row => row.enabled)) {
    const sharedServerContext = sharedSshServers.context()
    options = { ...options, sharedServerContext }
    prompt = `${prompt}\n\n${sharedServerContext}`
  }
  const connectorCredentialIsolation = options.connectorCredentialIsolation === true
  const runOptions = { ...options }
  delete runOptions.connectorCredentialIsolation
  if (!options.metadataOnly && !connectorCredentialIsolation && agent.kind === 'codex' && workspace
      && !codexDesktopSessions?.linked(options.modelGroupId)) {
    const current = workspace.state.messages.findLast(m => m.groupId === options.modelGroupId && m.role === 'user')
    runOptions.memoryTools = require('./workspace/history-background.cjs').tools(workspace, options.modelGroupId,
      { signal: options.signal, disabled: current?.memoryRecallDisabled === true,
        kinds: require('./workspace/history-memory.cjs').recallKinds(workspace, options.modelGroupId, current?.content || '') })
    if (!current?.memoryRecallDisabled && require('./workspace/history-memory.cjs').recallKinds(workspace, options.modelGroupId, current?.content || '')) {
      try {
        const catalog = await runOptions.memoryTools.call('veil_list_conversations', { cursor: '' })
        runOptions.memoryTools.instructions += '\nHost-verified authorized local conversation directory (availability, not proof all messages have been read): ' + JSON.stringify(catalog)
      } catch (error) {
        const code=/^MEMORY_[A-Z_]{1,60}$/.test(error.message)?error.message:'MEMORY_UNAVAILABLE'
        runOptions.memoryTools.instructions += '\nHost directory lookup status: '+code+'. Explain this uncertainty; do not infer missing records or request pasted records before trying the available tools.'
      }
    }
  }
  const directHarness = workspace?.state.groups.some(group => group.id === options.modelGroupId
    && group.conversationType === 'direct' && group.directAgentKind === 'deepseek-harness')
  if (!options.metadataOnly && !connectorCredentialIsolation && agent.kind === 'deepseek-harness' && (agent.harnessWeb || harnessSessions?.linked(options.modelGroupId) || directHarness)) {
    const nativeRequired = agent.harnessWeb || harnessSessions?.linked(options.modelGroupId)
    let nativeReady = true
    try { await harnessNativeLauncher.ensure() }
    catch (error) {
      // CLI-only installations keep their native CLI. Never replace an existing
      // Web session with a different transport after an execution/auth failure.
      if (nativeRequired || !agent.executable || error.message !== 'HARNESS_START_MISSING') throw error
      nativeReady = false
    }
    if (nativeReady) {
      await harnessSessions.ensureGroupSession(options.modelGroupId, { signal: options.signal })
      if (agentModels) Object.assign(runOptions, await agentModels.resolve({ kind: agent.kind, groupId: options.modelGroupId || '' },
        agentModels.capture(options.modelGroupId, options.modelTaskId)))
      return harnessSessions.run(agent, prompt, workdir, runOptions)
    }
  }
  if (!options.metadataOnly && !connectorCredentialIsolation && agent.kind === 'codex'
      && codexDesktopSessions?.linked(options.modelGroupId)) {
    if (agentModels) Object.assign(runOptions, await agentModels.resolve({ kind: 'codex', groupId: options.modelGroupId || '', source: codexDesktopSessions.source(options.modelGroupId) }))
    return codexDesktopSessions.run(agent, prompt, workdir, runOptions, runAgent)
  }
  if (!connectorCredentialIsolation && agentModels && SUPPORTED_KINDS.has(agent.kind)) {
    const preferences = agentModels.capture(options.modelGroupId, options.modelTaskId)
    const resolveModel = source => agentModels.resolve({ kind: agent.kind,
      groupId: options.modelGroupId || '', source: source || '' }, preferences)
    if (agent.kind === 'codex') runOptions.resolveModel = resolveModel
    else Object.assign(runOptions, await resolveModel())
  }
  if (!connectorCredentialIsolation && agent.kind === 'codex'
      && codexDesktopSessions?.relayContinuation(options.modelGroupId)) runOptions.codexSource = 'relay'
  const shellEnvironment = connectorCredentialIsolation ? null : await nativeShellEnvironment()
  if (!connectorCredentialIsolation && agent.kind === 'codex' && codexAccounts) {
    return codexAccounts.run(agent, prompt, workdir, runOptions, runAgent)
  }
  // OpenClaw runs through its isolated native runtime scope; every other Agent
  // CLI uses its own native credentials.
  const nativeRuntime = !connectorCredentialIsolation && agent.kind === 'openclaw'
    ? await resolveNativeOpenClawRuntime({
        executable: agent.executable,
        env: shellEnvironment.env,
        home: shellEnvironment.home,
      })
    : null
  const injected = connectorCredentialIsolation || agent.kind !== 'openclaw' || !nativeRuntime
    ? {}
    : nativeOpenClawOptions({
        storageRoot: app.getPath('userData'),
        workdir,
        sessionRef: runOptions.sessionRef,
        allowWrite: runOptions.sandbox === 'workspace-write',
        runtime: nativeRuntime,
        openclawVersion: agent.version,
      })
  const nativeEnv = connectorCredentialIsolation || agent.kind === 'openclaw'
    ? {}
    : {
        ...nativeCredentialEnvironment(agent.kind, shellEnvironment.env),
        ...(agent.kind === 'workbuddy' ? workBuddyEnvironment({
          env: shellEnvironment.env, home: shellEnvironment.home,
          modelId: runOptions.model || '',
          nativeModel: runOptions.workBuddyNativeModel === true,
        }) : {}),
        ...(shellEnvironment.env.PATH ? { PATH: shellEnvironment.env.PATH } : {}),
      }
  const callerEnv = connectorCredentialIsolation || agent.kind !== 'openclaw'
    ? runOptions.env
    : {}
  const hermesLocal = !connectorCredentialIsolation && agent.kind === 'hermes'
    && agentModels?.hermesMode(options.modelGroupId, agentModels.capture(options.modelGroupId, options.modelTaskId)) === 'local'
  const localHermesEnv = hermesLocal ? await hermesLocalRuntime.prepare(runOptions) : {}
  if (hermesLocal) {
    // Hermes ACP namespaces OpenAI-compatible custom providers as custom:<id>,
    // while Ollama itself receives the unprefixed tag.
    const localModel = localHermesEnv.OPENAI_MODEL || runOptions.model || runOptions.modelDefault
    if (localModel && !String(localModel).startsWith('custom:')) {
      runOptions.model = `custom:${localModel}`
      runOptions.modelDefault = `custom:${localModel}`
    }
  }
  return runAgent(agent, prompt, workdir, {
    ...runOptions,
    ...injected,
    env: {
      ...networkEnvironment(shellEnvironment?.env),
      ...nativeEnv, ...callerEnv, ...injected.env, ...localHermesEnv,
    },
  })
}

function localAttachmentSupport(kind) {
  if (customAgentStore?.has(kind)) {
    return { image: 32, audio: 32, video: 32, file: 32 }
  }
  const connectorSupport = agentConnectors?.attachmentSupport(kind)
  if (connectorSupport) return connectorSupport
  return {
    image: imageAttachmentLimit(kind),
    file: kind === 'opencodereview' ? 0 : 32,
  }
}

async function requestLocalSkillTrust({ binding, coordinates, manifest }) {
  const locale = String(app.getLocale?.() || '').toLowerCase()
  const compatibility = manifest.agents.map(agent => (
    `${agent.kind} ${agent.minVersion} - ${agent.maxVersion}`
  )).join(', ')
  const credentials = manifest.credentials.map(item => (
    `${item.credentialId} (${item.type})`
  )).join(', ') || (locale.startsWith('zh') ? '无' : 'None')
  const destinations = manifest.networkDestinations.join(', ')
    || (locale.startsWith('zh') ? '无' : 'None')
  const tools = manifest.tools.join(', ') || (locale.startsWith('zh') ? '无' : 'None')
  const detail = locale.startsWith('zh')
    ? [
        `Skill：${coordinates.name} (${manifest.identity.id} ${manifest.identity.version})`,
        `来源：${manifest.origin.type} / ${manifest.origin.publisher}`,
        `适配 Agent：${compatibility}`,
        `输入类型：${manifest.inputTypes.join(', ')}`,
        `工具：${tools}`,
        `权限：${manifest.permissionMode}`,
        `凭据：${credentials}`,
        `外联目标：${destinations}`,
        `副作用等级：${manifest.sideEffectClass}`,
        `清单哈希：${binding.contractHash}`,
        `内容哈希：${binding.contentHash}`,
      ].join('\n')
    : [
        `Skill: ${coordinates.name} (${manifest.identity.id} ${manifest.identity.version})`,
        `Origin: ${manifest.origin.type} / ${manifest.origin.publisher}`,
        `Compatible Agents: ${compatibility}`,
        `Input types: ${manifest.inputTypes.join(', ')}`,
        `Tools: ${tools}`,
        `Permission: ${manifest.permissionMode}`,
        `Credentials: ${credentials}`,
        `Network destinations: ${destinations}`,
        `Side-effect class: ${manifest.sideEffectClass}`,
        `Manifest hash: ${binding.contractHash}`,
        `Content hash: ${binding.contentHash}`,
      ].join('\n')
  const decision = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: locale.startsWith('zh') ? '批准本地 Skill' : 'Approve Local Skill',
    message: locale.startsWith('zh')
      ? '这是未签名的本地 Skill。仅在确认来源和权限范围后批准。'
      : 'This is an unsigned local Skill. Approve only after verifying its origin and permissions.',
    detail,
    buttons: locale.startsWith('zh') ? ['批准', '取消'] : ['Approve', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  return decision.response === 0
}

function createWorkspace() {
  cloudAgentStartRetry?.cancel()
  const privateRoot = path.join(app.getPath('userData'), 'veil-private')
  const contentBlobStore = new ContentBlobStore({
    rootPath: path.join(privateRoot, 'content-blobs'),
  })
  const skillSnapshotStore = new LocalSkillSnapshotStore({
    contentBlobStore,
    rootPath: path.join(privateRoot, 'skill-snapshots'),
  })
  skillTrustStore = new LocalSkillTrustStore({
    storagePath: path.join(privateRoot, 'skill-trust-audit.jsonl'),
  })
  const skillSnapshotSelections = new LocalSkillSnapshotSelections({
    catalog: skillCatalog,
    snapshotStore: skillSnapshotStore,
    contentBlobStore,
    trustStore: skillTrustStore,
    requestTrust: requestLocalSkillTrust,
  })
  knowledgeConnectors = new LocalKnowledgeConnectors({
    contentBlobStore,
    getObsidianVaultPath: () => knowledgeBaseStore?.state().obsidianVaultPath || '',
    storagePath: path.join(privateRoot, 'knowledge-connector-records.json'),
  })
  agentConnectors = new LocalAgentConnectors({
    manifestDirectory: path.join(app.getPath('userData'), 'agent-connectors', 'manifests'),
    packageStore: new AgentConnectorPackageStore({
      rootPath: path.join(privateRoot, 'agent-connector-packages'),
    }),
    instanceStore: new AgentConnectorInstanceStore({
      instanceStoragePath: path.join(app.getPath('userData'), 'agent-connectors', 'instances.json'),
      credentialStoragePath: path.join(privateRoot, 'agent-connector-credentials.json'),
      safeStorage: lazySafeStorage,
    }),
    runAgent: runCoreAgent,
  })
  const outcomeStore = new OutcomeStore({
    rootPath: path.join(privateRoot, 'outcomes'),
    contentBlobStore,
  })
  const runLedger = new RunLedger({
    storagePath: path.join(app.getPath('userData'), 'veil-run-ledger.json'),
  })
  const runtime = new CloudAgentRuntime({
    runLedger,
    outcomeStore,
    contentBlobStore,
    operationStore: new CloudAgentOperationStore({
      storagePath: path.join(privateRoot, 'cloud-agent-operations.json'),
    }),
    connectors: [],
  })
  cloudAgentRuntime = runtime
  channelIngressRuntime = new ChannelIngressRuntime({
    store: new ChannelInboxStore({
      storagePath: path.join(privateRoot, 'channel-inbox.json'),
    }),
    connectors: [],
  })
  const localWorkspace = new LocalWorkspace({
    storagePath: workspaceStoragePath(),
    sessionKind: (groupId, kind, taskId) => kind === 'hermes'
      && agentModels?.hermesMode(groupId, agentModels.capture(groupId, taskId)) === 'local' ? 'hermes-local' : kind,
    contentBlobStore,
    contextPackStore: new ContextPackStore({
      rootPath: path.join(privateRoot, 'context-packs'),
    }),
    outcomeStore,
    agentFitMatrix: FROZEN_AGENT_FIT_MATRIX,
    runLedger: cloudAgentRuntime.workspaceLedger(),
    detectAgents: async () => {
      const [installedAgents, customAgents] = await Promise.all([
        installer.detectedAgents(),
        customAgentStore.detectAgents(),
      ])
      if (!installedAgents.some(agent => agent.kind === 'deepseek-harness') && harnessSessions) {
        try {
          await harnessSessions.list({ includeTitles: false })
          installedAgents.push({ kind: 'deepseek-harness', name: 'DeepSeek Harness', version: 'Harness Web',
            installed: true, versionIdentified: true, compatibilityState: 'compatible', compatible: true,
            available: true, harnessWeb: true })
        } catch { /* The optional local service is not running. */ }
      }
      return [
        ...installedAgents,
        ...customAgents,
        ...agentConnectors.refresh(installedAgents),
      ]
    },
    resolveAttachments: input => attachments.availableStore().resolve(input),
    captureAgentOutputs: workdir => captureAgentOutputState(workdir),
    captureArtifactOutputs: (workdir, options) => captureArtifactOutputState(workdir, options),
    captureAgentOutcomeDescriptors,
    importAgentOutputs: input => importAgentOutputs(input, attachments.availableStore()),
    validateSkillSelections: (kind, selections) => skillSnapshotSelections.prepare(kind, selections),
    validateKnowledgeBaseSelections,
    imageAttachmentLimit,
    attachmentSupport: localAttachmentSupport,
    credentialState: async (kind, agent) => {
      if (agent?.harnessWeb) return { state: 'ready', source: 'local-harness-service' }
      if (customAgentStore.has(kind)) return { state: 'ready', source: 'custom-agent' }
      if (agentConnectors.has(kind)) return { state: 'ready', source: 'agent-connector' }
      const shellEnvironment = await nativeShellEnvironment()
      const codexSource = kind === 'codex' && codexAccounts
        ? await codexAccounts.get() : null
      if (codexSource?.mode === 'relay') {
        const profile = codexAccounts.sources.relay
        if (!profile) return { state: 'missing', source: 'native-auth-status' }
        try {
          const environment = await codexAccounts.environment(profile, shellEnvironment.env)
          if (profile.credentialKey) return { state: environment[profile.credentialKey] ? 'ready' : 'missing', source: 'native-auth-status' }
          return resolveNativeCredentialState(kind, { executable: agent?.executable, env: environment, home: shellEnvironment.home })
        } catch { return { state: 'missing', source: 'native-auth-status' } }
      }
      const readinessEnv = codexSource && codexSource.mode !== 'relay'
        ? { ...shellEnvironment.env, CODEX_HOME: codexAccounts.sources.account?.directory,
            OPENAI_API_KEY: '', OPENAI_BASE_URL: '', OPENAI_MODEL: '' }
        : shellEnvironment.env
      return resolveNativeCredentialState(kind, {
        executable: agent?.executable,
        env: readinessEnv,
        home: shellEnvironment.home,
        credentialSource: shellEnvironment.source,
        ...(kind === 'workbuddy' ? {
          modelId: workspace?.state.agentPreferences.workbuddy?.modelId,
          // Native choices use the CLI's own login. Their availability is
          // validated against the catalog at execution, without startup probes.
          nativeModel: !workBuddySettings(shellEnvironment).models.some(model => model.id === workspace?.state.agentPreferences.workbuddy?.modelId),
        } : {}),
      })
    },
    agentLabel: kind => customAgentStore.label(kind) || agentConnectors.label(kind),
    connectorRuntime: agentConnectors,
    naturalAgentResponses: true,
    generateConversationTitle: ({ agent, prompt, workdir, signal, groupId, runId }) => runCoreAgent(agent, prompt, workdir, {
      metadataOnly: true, sandbox: 'read-only', signal, timeoutMs: 12000,
      modelGroupId: groupId, modelTaskId: runId, sessionRef: '', maxTurns: 1,
    }),
    runAgent: async (agent, prompt, workdir, options = {}) => {
      const runner = async (nextPrompt, nextOptions) => {
        if (customAgentStore.has(agent.kind)) {
          if (sharedSshServers?.profiles.some(row => row.enabled)) {
            nextPrompt = `${nextPrompt}\n\n${sharedSshServers.context()}`
          }
          return customAgentStore.run(agent.kind, nextPrompt, workdir, {
            sandbox: nextOptions.sandbox, signal: nextOptions.signal, onActivity: nextOptions.onActivity,
            onProgress: nextOptions.onProgress, onEvent: nextOptions.onEvent,
            onOutboundPayload: nextOptions.onOutboundPayload, attachments: nextOptions.attachments,
          })
        }
        return runCoreAgent(agent, nextPrompt, workdir, nextOptions)
      }
      return sharedSshServers ? sharedSshServers.runWithQueries(runner, prompt, options) : runner(prompt, options)
    },
  })
  cloudAgentStartRetry = createCloudAgentStartRetry({
    runtime,
    isActive: candidate => !shutdownStarted && cloudAgentRuntime === candidate,
  })
  cloudAgentStartRetry.start()
  channelIngressRuntime.start().catch(() => {})
  return localWorkspace
}

async function localAgentCatalog() {
  const [catalog, customAgents, installedAgents] = await Promise.all([
    installer.catalog(),
    customAgentStore.catalog(),
    installer.detectedAgents(),
  ])
  agentConnectors?.refresh(installedAgents)
  const connectorAgents = agentConnectors?.catalog() || []
  const mergedAgents = new Map()
  for (const agent of [...catalog.agents, ...customAgents, ...connectorAgents]) {
    mergedAgents.set(agent.kind, agent)
  }
  const states = new Map((workspace?.snapshot().agents || []).map(agent => [agent.kind, agent]))
  return {
    ...catalog,
    agents: [...mergedAgents.values()].map((agent) => {
      const state = states.get(agent.kind)
      const support = localAttachmentSupport(agent.kind)
      return {
        ...agent,
        versionIdentified: Boolean(agent.installed && (state?.versionIdentified
          ?? agent.versionIdentified ?? agent.resolvedVersion)),
        compatible: Boolean(agent.installed && (state?.compatible
          ?? agent.compatible ?? agent.compatibilityState === 'compatible')),
        configured: Boolean(agent.installed && state?.configured),
        authenticated: Boolean(agent.installed && state?.authenticated),
        invocable: Boolean(agent.installed && state?.invocable),
        recentlyVerified: Boolean(agent.installed && state?.recentlyVerified),
        capabilities: state?.capabilities || agent.capabilities || null,
        available: Boolean(agent.installed && state?.invocable),
        credentialState: agent.installed
          ? (state?.credentialState || agent.credentialState || 'unknown')
          : 'missing',
        availabilitySource: agent.installed ? (state?.availabilitySource || 'unverified') : 'none',
        showInSidebar: Boolean(agent.installed && state?.showInSidebar),
        attachmentTypes: Object.entries(support)
          .filter(([, limit]) => Number(limit) > 0)
          .map(([type]) => type),
      }
    }),
  }
}

let hermesRepairScheduled = false
let nativeHistoryStartupScheduled = false
async function refreshLocalAgentState() {
  const target = workspace
  if (!target) return null
  const task = localAgentRefreshQueue.then(async () => {
    if (workspace !== target) return workspace?.snapshot() || null
    await nativeShellEnvironment({ refresh: true })
    if (!hermesRepairScheduled) {
      hermesRepairScheduled = true
      require('./agents/hermes-startup-repair.cjs').repairHermesAtStartup().then(result => {
        if (result.status === 'repaired' || result.status === 'unresolved') {
          installer?.invalidateDetectionCache()
          refreshLocalAgentState().catch(() => {})
        }
      })
    }
    const snapshot = await target.refreshAgents()
    if (workspace !== target) return workspace?.snapshot() || null
    if (!nativeHistoryStartupScheduled && harnessSessions) {
      try {
        if (require('./workspace/personal-memory.cjs').readMemorySettings(target).enabled) {
          nativeHistoryStartupScheduled = true
          void harnessSessions.syncNativeHistory().catch(() => {})
        }
      } catch { /* The memory settings UI reports malformed configuration separately. */ }
    }
    return snapshot
  })
  localAgentRefreshQueue = task.catch(() => {})
  return task
}

function initializeWorkspace() {
  if (workspace) return workspace
  const next = createWorkspace()
  workspace = next
  workspaceChangedListener = notifyWorkspaceChanged
  workspaceRunFinishedListener = notifyRunFinished
  workspaceRunEventListener = event => {
    notifyWorkspaceRunEvent(event)
    const normalized = normalizeRunEvent(event)
    if (normalized) consultationWindows?.runEvent(normalized)
  }
  next.on('changed', workspaceChangedListener)
  next.on('run-finished', workspaceRunFinishedListener)
  next.on('run-event', workspaceRunEventListener)
  return next
}

function createWindow({ deferLoad = false } = {}) {
  const startupManaged = deferLoad && shouldShowStartupWindow()
  mainWindowReady = false
  mainContentReady = false
  if (mainContentReadyTimer) clearTimeout(mainContentReadyTimer)
  mainContentReadyTimer = null
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
    title: 'Veil',
    show: false,
    skipTaskbar: shouldShowStartupWindow(),
    icon: appIconImage() || appIconPath(),
    backgroundColor: nativeTheme?.shouldUseDarkColors ? '#181818' : '#f3f6f8',
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 16 },
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: startupManaged ? ['--veil-startup-managed'] : [],
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  })
  if (process.platform === 'win32') {
    mainWindow.setAppDetails?.({
      appId: WINDOWS_APP_USER_MODEL_ID,
      appIconPath: appIconPath(),
    })
    mainWindow.setIcon?.(appIconImage() || appIconPath())
  }
  // Paint the local shell while Agent discovery runs in parallel; both the
  // catalog updates and first paint must settle before the startup handoff.
  const createdWindow = mainWindow
  createdWindow.once('ready-to-show', () => {
    if (createdWindow.isDestroyed()) return
    mainWindowReady = true
    if (startupManaged && !mainContentReady) {
      // Never silently expose an unfinished workspace on timeout. The local
      // recovery page explains the failure and asks the user to restart.
      mainContentReadyTimer = setTimeout(() => {
        mainContentReadyTimer = null
        if (createdWindow.isDestroyed() || mainWindow !== createdWindow) return
        void Promise.resolve(showOfflinePage('STARTUP_READINESS_TIMEOUT')).then(() => {
          if (createdWindow.isDestroyed() || mainWindow !== createdWindow) return
          mainContentReady = true
          if (startupAnimationFinished) handoffMainWindow()
        })
      }, STARTUP_READINESS_TIMEOUT_MS)
      mainContentReadyTimer.unref?.()
    }
    if (startupAnimationFinished && startupManaged) {
      handoffMainWindow()
      return
    }
    if (!startupManaged) {
      revealMainWindow()
      return
    }
  })
  mainWindow.webContents.session.setPermissionCheckHandler?.(() => false)
  mainWindow.webContents.session.setPermissionRequestHandler?.((
    _webContents, _permission, callback,
  ) => callback(false))
  mainWindow.webContents.session.setDevicePermissionHandler?.(() => false)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedLocalNavigation(url)) return
    event.preventDefault()
    openExternalUrl(url)
  })
  mainWindow.webContents.on('did-fail-load', (
    _event, errorCode, _errorDescription, validatedUrl, isMainFrame,
  ) => {
    if (!isMainFrame || errorCode === -3) return
    try {
      if (new URL(validatedUrl).pathname.endsWith('/offline.html')) return
    } catch { /* invalid URLs fall through to the offline page */ }
    showOfflinePage(errorCode)
  })
  createdWindow.webContents.on('did-finish-load', () => {
    flushPendingOpenGroup()
    syncStartupLocaleFromApp(createdWindow)
  })
  // A crashed renderer used to leave a blank window; reload it so the
  // workspace (whose state lives in the main process) comes back.
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    recordMainProcessFault('render-process-gone', details?.reason || 'unknown')
    if (details?.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reload()
    }
  })
  mainWindow.on('closed', () => {
    closeStartupWindow()
    for (const resolve of startupReadyResolvers.splice(0)) resolve(false)
    if (mainContentReadyTimer) clearTimeout(mainContentReadyTimer)
    mainContentReadyTimer = null
    mainWindow = null
  })
  if (startupManaged) createStartupWindow()
  if (!deferLoad) loadFrontend()
  flushPendingOpenGroup()
  return mainWindow
}

const {
  activateMainWindow,
  openLocalGroup,
  flushPendingOpenGroup,
  notifyRunFinished,
  notifyWorkspaceRunEvent,
} = createRunNotificationCoordinator({
  Notification,
  app,
  appIconImage,
  appIconPath,
  createWindow,
  getMainWindow: () => mainWindow,
  isLocalAgentKind,
  isShutdownStarted: () => shutdownStarted,
  isTrustedLocalWebContents,
  normalizeRunEvent,
  showReplyPreviews: () => notificationPreferences?.get().showReplyPreviews !== false,
})

function registerIpc() {
  registerTrustedHandle('notification-preferences:get', (...args) => {
    if (args.length) throw new Error('NOTIFICATION_PREFERENCES_INVALID')
    return notificationPreferences?.get() || { showReplyPreviews: true }
  })
  registerTrustedHandle('notification-preferences:save', input => notificationPreferences.save(input))
  const { SshTerminalService } = require('./shell/ssh-terminal-service.cjs')
  sshTerminalService = new SshTerminalService({
    getServers: () => sharedSshServers,
    registerTrustedHandle,
    send: event => {
      if (!shutdownStarted && mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('ssh-terminal:event', event)
      }
    },
    isShutdownStarted: () => shutdownStarted,
  })
  sshTerminalService.register()
  const { SftpService } = require('./shell/sftp-service.cjs')
  sftpService = new SftpService({
    getServers: () => sharedSshServers,
    registerTrustedHandle, dialog, getMainWindow: () => mainWindow,
    home: app.getPath('home'), getLocale: () => app.getLocale(),
    isShutdownStarted: () => shutdownStarted,
    send: event => {
      if (!shutdownStarted && mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('sftp:event', event)
      }
    },
  })
  sftpService.register()
  registerTrustedHandle('local-startup:ready', (...args) => {
    if (args.length) throw new Error('LOCAL_STARTUP_INPUT_INVALID')
    if (mainContentReadyTimer) clearTimeout(mainContentReadyTimer)
    mainContentReadyTimer = null
    mainContentReady = true
    const completion = startupWindow ? new Promise(resolve => startupReadyResolvers.push(resolve)) : Promise.resolve(true)
    if (startupAnimationFinished) handoffMainWindow()
    return completion
  })
  const { ConsultationWindows } = require('./shell/consultation-windows.cjs')
  consultationWindows = new ConsultationWindows({
    BrowserWindow, screen: electron.screen,
    storagePath: path.join(app.getPath('userData'), 'veil-consultations.json'),
    frontendPath: frontendPath(), preloadPath: path.join(__dirname, 'preload.cjs'),
    getWorkspace: () => workspace, getMainWindow: () => mainWindow,
    agentModels: () => agentModels,
    getLinkedSession: groupId => harnessSessions?.linked(groupId)
      ? { session: harnessSessions, busyError: 'LOCAL_HARNESS_BUSY' }
      : codexDesktopSessions?.linked(groupId) ? { session: codexDesktopSessions, busyError: 'LOCAL_CODEX_DESKTOP_BUSY' } : null,
    attachments, attachmentSupport: localAttachmentSupport,
    pickAttachments: async win => {
      const { ATTACHMENT_FILE_EXTENSIONS } = require('./attachments/attachment-records.cjs')
      const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Files', extensions: ATTACHMENT_FILE_EXTENSIONS }] })
      if (shutdownStarted) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
      return result.canceled ? [] : result.filePaths
    },
    pickImages: async win => {
      const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] })
      if (shutdownStarted) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
      return result.canceled ? [] : result.filePaths
    },
    defaultDirectory: () => app.getPath('documents'), dark: () => nativeTheme?.shouldUseDarkColors,
    icon: () => appIconImage() || appIconPath(), openExternalUrl,
    focusMain: groupId => openLocalGroup(groupId),
    referenceToMain: value => {
      activateMainWindow()
      const target = mainWindow
      const deliver = () => {
        if (target && !target.isDestroyed() && isTrustedLocalWebContents(target.webContents)) {
          target.webContents.send('consultation:reference-draft', value)
        }
      }
      if (target?.webContents.isLoadingMainFrame?.() || (target && !isTrustedLocalWebContents(target.webContents))) {
        target.webContents.once('did-finish-load', deliver)
      } else deliver()
    },
  })
  consultationWindows.register(ipcMain, () => shutdownStarted)
  registerClipboardIpc({
    ipcMain, clipboard: electron.clipboard, frontendPath: frontendPath(),
    getWindows: () => [mainWindow, ...[...new Set(consultationWindows.entries.values())].map(entry => entry.window)],
    isShuttingDown: () => shutdownStarted,
  })
  registerTrustedHandle('consultation:open', async input => {
    const snapshot = workspace.snapshot()
    const source = snapshot.groups.find(group => group.id === input?.sourceGroupId)
    if (input && typeof input === 'object' && !Array.isArray(input) && !input.groupId && !input.selection
      && source?.conversationType === 'direct' && source.directAgentKind === 'deepseek-harness') {
      input = { ...input, selection: await nativeHarness.selectedText() }
    }
    return consultationWindows.open(input, snapshot)
  })
  const { HarnessNativeView } = require('./shell/harness-native-view.cjs')
  const nativeHarness = new HarnessNativeView({ WebContentsView: electron.WebContentsView, getWindow: () => mainWindow, getHarness: () => harnessSessions, launcher: harnessNativeLauncher,
    copyUi: { Menu, clipboard: electron.clipboard, dialog } })
  registerTrustedHandle('harness-native:show', rect => nativeHarness.show(rect))
  registerTrustedHandle('harness-native:status', () => ({ stage: ['starting','authenticating','loading','ready'].includes(nativeHarness.stage) ? nativeHarness.stage : 'starting' }))
  registerTrustedHandle('harness-native:resize', rect => nativeHarness.resize(rect))
  registerTrustedHandle('harness-native:hide', () => nativeHarness.hide())
  registerTrustedHandle('harness-native:suspend', (...args) => {
    if (args.length) throw new Error('HARNESS_VIEW_INPUT_INVALID')
    return nativeHarness.suspend()
  })
  registerTrustedHandle('harness-native:quote', text => nativeHarness.appendQuote(text))
  registerDesktopIpc({
    app,
    attachmentIdsFromSnapshot,
    attachments,
    customAgentStore,
    dialog,
    getAttachmentStore: () => attachmentStore,
    getAgentConnectors: () => agentConnectors,
    getSharedSshServers: () => sharedSshServers,
    getMainWindow: () => mainWindow,
    getWorkspace: () => workspace,
    getCodexAccounts: () => codexAccounts,
    getCodexDesktopSessions: () => codexDesktopSessions,
    getHarnessSessions: () => harnessSessions,
    ensureHarnessReady: () => harnessNativeLauncher.ensure(),
    getAiapiWallet: () => aiapiWallet,
    getDeepSeekAccount: () => deepSeekAccount,
    getAgentModels: () => agentModels,
    getWorkBuddySettings: async () => {
      const shell = await nativeShellEnvironment()
      return workBuddySettings({ ...shell, modelId: workspace?.state.agentPreferences.workbuddy?.modelId })
    },
    installer,
    isShutdownStarted: () => shutdownStarted,
    knowledgeBaseStore,
    getKnowledgeConnectors: () => knowledgeConnectors,
    knowledgeBaseGuideUrl,
    loadKnowledgeBaseSources,
    localAgentCatalog,
    openExternalUrl,
    getOutcomeStore: () => workspace?.outcomeStore,
    getSkillTrustStore: () => skillTrustStore,
    refreshLocalAgentState,
    registerTrustedHandle,
    skillCatalog,
  })
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (...args) => {
    activateMainWindow(...args)
  })

  app.whenReady().then(async () => {
    if (shouldShowStartupWindow()) createWindow({ deferLoad: true })
    try {
      migrateLegacyProductData(app.getPath('userData'))
    } catch (error) {
      console.error(
        'VEIL_PRODUCT_DATA_MIGRATION_ABORTED',
        error?.diagnostic || { status: 'failed', code: String(error?.code || '') },
      )
      app.quit()
      return
    }
    const attachmentReferences = persistedAttachmentReferences(workspaceStoragePath())
    customAgentStore = new CustomAgentStore({
      storagePath: path.join(app.getPath('userData'), 'veil-custom-agents.json'),
    })
    sharedSshServers = new SharedSshServers({ storagePath: path.join(app.getPath('userData'), 'shared-ssh-servers.json'), home: app.getPath('home') })
    const { NotificationPreferences } = require('./shell/notification-preferences.cjs')
    notificationPreferences = new NotificationPreferences(path.join(app.getPath('userData'), 'notification-preferences.json'))
    // The shared Provider store was removed; drop any legacy encrypted
    // credentials so they do not linger on disk unread.
    try {
      const { rmSync } = require('node:fs')
      rmSync(path.join(app.getPath('userData'), 'veil-provider.json'), { force: true })
    } catch { /* best-effort cleanup */ }
    knowledgeBaseStore = new KnowledgeBaseStore({
      storagePath: path.join(app.getPath('userData'), 'veil-knowledge-base.json'),
    })
    try {
      attachmentStore = new AttachmentStore({
        rootPath: path.join(app.getPath('userData'), 'attachments'),
      })
    } catch {
      attachmentStore = null
    }
    attachments.registerProtocol(protocol)
    skillCatalog = new LocalSkillCatalog({ home: app.getPath('home') })
    codexAccounts = new CodexAccountService({
      home: app.getPath('home'),
      storagePath: path.join(app.getPath('userData'), 'codex-accounts.json'),
      getEnvironment: async () => (await nativeShellEnvironment()).env,
      getAgent: async () => (await installer.detectedAgents()).find(agent => agent.kind === 'codex'),
      isSessionRunning: () => Boolean(codexDesktopSessions?.running.size),
    })
    codexDesktopSessions = new CodexDesktopSessions({
      home: app.getPath('home'),
      localAppData: process.env.LOCALAPPDATA || app.getPath('appData'),
      storagePath: path.join(app.getPath('userData'), 'veil-private', 'codex-desktop-sessions.json'),
      getWorkspace: () => workspace,
      runtimes: async () => (await codexAccounts.sessionRuntimes()) || discoverRuntimes(app.getPath('home'), process.env.LOCALAPPDATA || app.getPath('appData')),
      resolveRuntime: link => codexAccounts.relayProfiles.runtime(link.home),
      resolveEnvironment: async link => {
        const profile = nativeProfile(link.home, link.source || 'account')
        if (link.source === 'relay' && (profile.provider !== link.provider || profile.credentialKey !== link.credentialKey)) throw new Error('LOCAL_CODEX_SOURCE_CHANGED')
        return codexAccounts.environment(profile, (await nativeShellEnvironment()).env)
      },
    })
    harnessSessions = new HarnessWebSessions({
      storagePath: path.join(app.getPath('userData'), 'veil-private', 'harness-sessions.json'),
      getWorkspace: () => workspace,
      onSyncError: error => recordMainProcessFault('HARNESS_HISTORY_SYNC_FAILED', syncDiagnostic(error)),
    })
    personalMemory = new (require('./workspace/personal-memory.cjs').PersonalMemory)({ getWorkspace: () => workspace })
    personalMemory.start()
    registerTrustedHandle('personal-memory:get', () => personalMemory.get())
    registerTrustedHandle('personal-memory:catalog', () => personalMemory.catalog())
    registerTrustedHandle('personal-memory:save', input => personalMemory.save(input))
    registerTrustedHandle('personal-memory:run', () => { void personalMemory.run().catch(() => {}); return personalMemory.get() })
    registerTrustedHandle('personal-memory:open-folder', () => shell.openPath(path.dirname(workspace.storagePath)))
    aiapiWallet = new AiapiWalletService({
      storagePath: path.join(app.getPath('userData'), 'aiapi-wallet-credential.json'),
      safeStorage: lazySafeStorage,
      fetch: globalThis.fetch,
      accountSession: new AiapiAccountSession({
        BrowserWindow, session: electron.session, safeStorage: lazySafeStorage,
        storagePath: path.join(app.getPath('userData'), 'aiapi-wallet-account.json'),
        parent: () => mainWindow,
        onConnected: () => { void Promise.resolve(aiapiWallet.inFlight).then(() => aiapiWallet.refresh()) },
      }),
    })
    deepSeekAccount = new DeepSeekAccountService({
      storagePath: path.join(app.getPath('userData'), 'deepseek-account-credential.json'),
      safeStorage: lazySafeStorage,
      fetch: globalThis.fetch,
    })
    aiapiWallet.on('changed', value => {
      if (mainWindow && !mainWindow.isDestroyed() && isTrustedLocalWebContents(mainWindow.webContents)) {
        mainWindow.webContents.send('local-aiapi-wallet:changed', value)
      }
    })
    codexAccounts.on('changed', value => {
      if (mainWindow && !mainWindow.isDestroyed() && isTrustedLocalWebContents(mainWindow.webContents)) {
        mainWindow.webContents.send('local-codex:changed', value)
      }
      if (codexRelaySync && !codexRelaySync.closed) void codexRelaySync.tick()
    })
    installer = new AgentInstaller({
      detectAgents: detectLocalAgents,
      listSkills: kind => skillCatalog.list(kind),
    })
    agentModels = new AgentModelService({
      storagePath: path.join(app.getPath('userData'), 'agent-models.json'),
      groupExists: id => workspace?.state.groups.some(group => group.id === id) === true,
      legacyDefault: kind => kind === 'workbuddy' ? workspace?.state.agentPreferences?.workbuddy?.modelId || '' : '',
      sessionCatalog: async (query, refresh) => {
        if (query.kind !== 'deepseek-harness' || !query.groupId || !harnessSessions?.linked(query.groupId)) return null
        try { return await harnessSessions.models(query.groupId, refresh) }
        catch { return { supported: true, nativeSession: true, models: [], error: 'unavailable' } }
      },
      onSaved: async (query, choice) => {
        if (query.kind === 'hermes' && query.source === 'local') {
          const clearCatalog = () => agentModels.cache.delete(agentModels.key({ kind: 'hermes', source: 'local' }))
          clearCatalog()
          void Promise.resolve().then(() => hermesLocalRuntime.warm(choice.modelId)).catch(() => {}).finally(clearCatalog)
        }
        if (query.kind === 'workbuddy' && !query.groupId && workspace) {
          workspace.state.agentPreferences.workbuddy = { ...workspace.state.agentPreferences.workbuddy, modelId: choice.modelId }
          delete workspace.state.agentRuntime.workbuddy
          workspace.save()
          await refreshLocalAgentState()
        }
      },
      discover: async ({ kind, source }) => {
        if (kind === 'hermes' && source === 'local') return hermesLocalRuntime.catalog()
        const native = await nativeShellEnvironment()
        const agent = (await installer.detectedAgents()).find(item => item.kind === kind && item.executable)
        if (!agent) throw new Error('LOCAL_MODEL_CATALOG_UNAVAILABLE')
        if (kind === 'workbuddy') {
          // Metadata discovery must not scan the user's home or active project
          // for workspace instructions before answering the model catalog.
          const cwd = path.join(app.getPath('userData'), 'veil-private', 'model-discovery', 'workbuddy')
          await fs.promises.mkdir(cwd, { recursive: true })
          return readWorkBuddyModels(agent, { ...native,
            env: { ...nativeCredentialEnvironment(kind, native.env), PATH: native.env.PATH },
          }, { cwd, timeoutMs: 20000 })
        }
        if (kind === 'codex') {
          await codexAccounts.discover()
          const profile = codexAccounts.sources[source]
          if (!profile) throw new Error('LOCAL_MODEL_CATALOG_UNAVAILABLE')
          return readNativeModels(await codexAccounts.agentFor(profile, agent), await codexAccounts.environment(profile, native.env), {
            cwd: app.getPath('home'), sqliteHome: codexAccounts.sqliteHome(profile, 'models'), credentialKey: profile.credentialKey,
          })
        }
        return readNativeModels(agent, { ...nativeCredentialEnvironment(kind, native.env), PATH: native.env.PATH }, { cwd: app.getPath('home') })
      },
    })
    installer.on('changed', state => {
      if (mainWindow && !mainWindow.isDestroyed()
          && isTrustedLocalWebContents(mainWindow.webContents)) {
        mainWindow.webContents.send('local-agent-installer:changed', state)
      }
      if (state.phase === 'completed') {
        refreshLocalAgentState().catch(() => {})
      }
    })
    initializeWorkspace()
    harnessHistorySync = new HarnessHistorySync({
      sync: () => harnessSessions.syncNativeHistory(),
      enabled: () => require('./workspace/personal-memory.cjs').readMemorySettings(workspace).enabled,
      paused: () => shutdownStarted || Boolean(workspace?.activeRuns?.size),
      onError: error => recordMainProcessFault('HARNESS_HISTORY_SYNC_FAILED', syncDiagnostic(error)),
      onStatus: status => require('./security/private-file.cjs').atomicWritePrivateFile(
        path.join(app.getPath('userData'), 'veil-private', 'harness-history-sync.json'), JSON.stringify(status)),
    })
    harnessHistorySync.start()
    try {
      mobileService = new VeilMobileService({
        storagePath: path.join(app.getPath('userData'), 'veil-private', 'mobile-access.json'),
        getWorkspace: () => workspace,
        getAttachmentStore: () => attachments.availableStore(),
        nativeImage: electron.nativeImage,
        decodeImage: require('./remote/mobile-image-decoder.cjs').createMobileImageDecoder(electron.WebContentsView),
        attachmentSupport: localAttachmentSupport,
        getModels: () => agentModels,
        boundModelSource: groupId => codexDesktopSessions?.source(groupId) || '',
        nativeStatus: groupId => codexDesktopSessions?.status(groupId),
        enqueueNative: (...args) => codexDesktopSessions.enqueueNative(...args),
        nativeDelivery: (...args) => codexDesktopSessions.nativeDelivery(...args),
        hydrateConversation: async groupId => {
          if (codexDesktopSessions?.source(groupId) === 'relay') await codexDesktopSessions.refresh(groupId)
        },
        linkedBusy: async groupId => {
          if (harnessSessions?.linked(groupId) && (await harnessSessions.refresh(groupId)).running) return true
          if (codexDesktopSessions?.linked(groupId) && (await codexDesktopSessions.refresh(groupId)).running) return true
          return false
        },
      })
      if (mobileService.data.enabled) await mobileService.start()
      registerMobileIpc()
    } catch (error) {
      await mobileService?.close().catch(() => {})
      mobileService = null
      recordMainProcessFault('MOBILE_ACCESS_UNAVAILABLE', error)
    }
    if (attachmentStore && attachmentReferences) {
      try {
        attachmentStore.cleanup(attachmentReferences)
      } catch { /* orphan cleanup is best effort; the validated store remains usable */ }
    }
    registerIpc()
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]) : null)
    if (process.platform === 'darwin') {
      const icon = appIconImage()
      if (icon) app.dock?.setIcon?.(icon)
    }
    if (mainWindow) loadFrontend()
    else createWindow()
    codexRelaySync = new CodexRelaySync({
      sessions: codexDesktopSessions,
      runtimes: async () => codexAccounts.relayProfiles?.configured?.() ? codexAccounts.relaySessionRuntimes() : [],
      viewedGroups: () => [...(mobileService?.clients || [])].map(client => client.groupId),
      onError: error => recordMainProcessFault('CODEX_HISTORY_SYNC_FAILED', syncDiagnostic(error)),
    })
    codexRelaySync.start()
    app.on('activate', () => {
      if (shutdownStarted) return
      if (!mainWindow || mainWindow.isDestroyed()) createWindow()
    })
  }).catch(error => {
    closeStartupWindow()
    recordMainProcessFault('STARTUP_INITIALIZATION_FAILED', error)
    dialog.showErrorBox(
      'Veil',
      '启动失败，请重试。/ Startup failed. Please try again.',
    )
    app.quit()
  })

  app.on('window-all-closed', () => {
    let channelReceiverActive = false
    try {
      channelReceiverActive = channelIngressRuntime?.status().receiverCount > 0
    } catch { /* An unavailable optional Channel must not keep the process alive. */ }
    if (process.platform !== 'darwin' && !channelReceiverActive && !mobileService?.server?.listening) app.quit()
  })

  app.on('before-quit', (event) => {
    event.preventDefault()
    closeStartupWindow()
    if (startupFallbackTimer) clearTimeout(startupFallbackTimer)
    startupFallbackTimer = null
    if (quitCleanup) return
    shutdownStarted = true
    harnessHistorySync?.close()
    codexRelaySync?.close()
    personalMemory?.close()
    cloudAgentStartRetry?.cancel()
    cloudAgentStartRetry = null
    installer?.cancelPending()
    const installerState = installer?.state()
    const installRunning = Boolean(installerState?.canCancel)
    if (installRunning) installer.cancel(installerState.taskId)
    quitCleanup = runQuitCleanup([
      () => mobileService?.close(),
      () => channelIngressRuntime?.shutdown(),
      () => sharedSshServers?.close(),
      () => sshTerminalService?.close(),
      () => sftpService?.close(),
      () => cloudAgentRuntime?.shutdown(),
      async () => {
        try {
          await workspace?.stopAll()
        } finally {
          await shutdownAcpSessionRuntime()
          await shutdownCodexAppServers()
        }
      },
      () => installer?.waitForIdle(),
    ]).then(() => {
      app.exit(0)
    })
  })
}

module.exports = {
  isTrustedLocalRenderer,
  isTrustedLocalWebContents,
  runQuitCleanup,
}
