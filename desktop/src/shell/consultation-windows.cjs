const fs = require('node:fs')
const path = require('node:path')
const { isTrustedLocalRenderer, isAllowedLocalNavigation } = require('./main-renderer-security.cjs')
const { permissionModeFor } = require('../agents/conversation-permissions.mjs')
const { attachmentType } = require('../workspace/local-workspace-message-records.cjs')

const CHANNELS = ['get', 'send', 'enqueue', 'cancel-followup', 'steer', 'stop', 'session', 'new', 'pin', 'close', 'reference', 'context', 'open-main', 'ready', 'models-get', 'models-set', 'permission-set',
  'image-import', 'image-pick', 'image-preview', 'image-source', 'image-discard',
  'attachment-import', 'attachment-pick', 'attachment-preview', 'attachment-inspect', 'attachment-open', 'attachment-discard']
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const imageMetadata = ({ id, name, mimeType, size }) => ({ id, name, mimeType, size })
const identifier = value => typeof value === 'string' && /^[^\x00-\x1f\x7f]{1,100}$/u.test(value)
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
function fail(code) { throw new Error(code) }

// Auxiliary renderers are registered by identity and receive only their Agent's
// conversation. They never inherit the main window's IPC privileges.
class ConsultationWindows {
  constructor(options) {
    Object.assign(this, options)
    this.entries = new Map()
    this.sessions = {}
    this.imageDrafts = new Map()
    this.sendingImages = new Set()
    try {
      const value = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      if (plain(value)) this.sessions = value
    } catch { /* A first launch has no consultation index. */ }
  }

  register(ipcMain, shuttingDown = () => false) {
    for (const action of CHANNELS) ipcMain.handle(`consultation:${action}`, (event, input) => {
      if (shuttingDown()) fail('DESKTOP_CLIENT_SHUTTING_DOWN')
      const entry = [...this.entries.values()].find(item => item.window.webContents === event.sender)
      if (!entry || !isTrustedLocalRenderer(event, entry.window.webContents, this.frontendPath)) {
        fail('DESKTOP_CLIENT_ACCESS_DENIED')
      }
      return this.handle(entry, action, input)
    })
  }

  groups(kind, snapshot = this.getWorkspace().snapshot()) {
    const ids = Array.isArray(this.sessions[kind]) ? this.sessions[kind] : []
    const groups = new Map(snapshot.groups.filter(group => group.conversationType === 'direct'
      && group.directAgentKind === kind).map(group => [group.id, group]))
    return [...new Set([...ids, ...groups.keys()])].map(id => groups.get(id)).filter(Boolean)
  }

  save() {
    fs.mkdirSync(path.dirname(this.storagePath), { recursive: true })
    const temporary = `${this.storagePath}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(this.sessions), { mode: 0o600 })
    fs.renameSync(temporary, this.storagePath)
  }

  createSession(entry, snapshot = this.getWorkspace().snapshot()) {
    const workspace = this.getWorkspace()
    const source = snapshot.groups.find(group => group.id === entry.sourceGroupId)
    const existing = this.groups(entry.kind, snapshot)
    const group = workspace.createGroup({
      conversationType: 'direct', directAgentKind: entry.kind, agentKinds: [entry.kind],
      autoTitle: true,
      name: `${entry.label} · ${existing.length + 1}`, workdir: source?.workdir || this.defaultDirectory(), allowWrite: false,
    })
    this.sessions[entry.kind] = [group.id, ...existing.map(item => item.id)]
    this.save()
    entry.groupId = group.id
    return group
  }

  async open(input, initialSnapshot) {
    if (!plain(input) || Object.keys(input).some(key => !['kind', 'groupId', 'sourceGroupId', 'selection', 'point', 'newSession'].includes(key))
      || typeof input.kind !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(input.kind)
      || (input.groupId != null && !identifier(input.groupId))
      || (input.newSession != null && typeof input.newSession !== 'boolean')
      || (input.sourceGroupId != null && input.sourceGroupId !== '' && !identifier(input.sourceGroupId))
      || (input.selection != null && (typeof input.selection !== 'string' || input.selection.length > 16000))
      || (input.point != null && (!plain(input.point) || Object.keys(input.point).some(key => !['x', 'y'].includes(key))
        || ![input.point.x, input.point.y].every(value => Number.isFinite(value) && Math.abs(value) < 100000)))) fail('CONSULTATION_INPUT_INVALID')
    let snapshot = initialSnapshot || this.getWorkspace().snapshot()
    const agent = snapshot.agents.find(item => item.kind === input.kind)
    if (!agent || (!agent.available && !input.groupId)) fail('LOCAL_AGENT_UNAVAILABLE')
    if (input.sourceGroupId && !snapshot.groups.some(group => group.id === input.sourceGroupId)) fail('LOCAL_GROUP_NOT_FOUND')
    const knownGroups = this.groups(input.kind, snapshot)
    if (input.groupId && !knownGroups.some(group => group.id === input.groupId)) fail('LOCAL_GROUP_NOT_FOUND')
    // Calls without a source are restores (startup/history compatibility). A
    // tear-off always carries its source group and therefore creates a fresh
    // conversation unless it explicitly names an existing group.
    const requestedGroupId = input.groupId || (!input.newSession && !input.sourceGroupId ? knownGroups[0]?.id : '')
    let entry = requestedGroupId ? this.entries.get(requestedGroupId) : null
    if (entry && !entry.window.isDestroyed()) {
      // Reopening history focuses its owner; never replace its draft or return target.
      if (!entry.presented) return entry.opened
      if (entry.window.isMinimized?.()) entry.window.restore()
      entry.window.show(); entry.window.focus()
      return { groupId: entry.groupId }
    }
    // Existing chats carry their own history and permissions, never a quote
    // from whichever unrelated chat happens to be selected.
    entry = { kind: input.kind, label: agent.label || input.kind, sourceGroupId: input.sourceGroupId !== requestedGroupId ? input.sourceGroupId || '' : '',
      context: input.groupId ? '' : input.selection?.trim() || '', readOnlyRequired: !input.groupId && input.kind !== 'workbuddy', pinned: false, window: null }
    entry.groupId = requestedGroupId || ''
    if (!entry.groupId) {
      const group = this.createSession(entry, snapshot)
      snapshot = { ...snapshot, groups: [group, ...snapshot.groups.filter(item => item.id !== group.id)] }
      this.broadcast(snapshot)
    }
    const area = this.screen.getDisplayNearestPoint(input.point || this.screen.getCursorScreenPoint()).workArea
    const width = Math.min(510, area.width), height = Math.min(710, area.height)
    const origin = input.point || this.screen.getCursorScreenPoint()
    const win = new this.BrowserWindow({
      width, height, minWidth: Math.min(360, width), minHeight: Math.min(420, height),
      x: Math.round(Math.max(area.x, Math.min(origin.x - 48, area.x + area.width - width))),
      y: Math.round(Math.max(area.y, Math.min(origin.y - 32, area.y + area.height - height))),
      modal: false, show: false, skipTaskbar: false,
      title: `${snapshot.groups.find(group => group.id === entry.groupId)?.name || entry.label} · ${entry.label} · Veil`, autoHideMenuBar: true,
      backgroundColor: this.dark() ? '#181818' : '#f3f6f8', icon: this.icon(),
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
      webPreferences: { preload: this.preloadPath, contextIsolation: true, nodeIntegration: false,
        sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, backgroundThrottling: false },
    })
    entry.window = win
    this.entries.set(entry.groupId, entry)
    entry.opened = new Promise((resolve, reject) => { entry.resolveOpen = resolve; entry.rejectOpen = reject })
    entry.opened.catch(() => {}) // Closing/loading may reject before loadFile settles.
    const failOpen = () => {
      clearTimeout(entry.openTimer)
      entry.rejectOpen(new Error('CONSULTATION_WINDOW_UNAVAILABLE'))
    }
    entry.openTimer = setTimeout(() => { failOpen(); if (!win.isDestroyed()) win.close() }, this.readyTimeoutMs || 15000)
    win.webContents.setWindowOpenHandler(({ url }) => { this.openExternalUrl(url); return { action: 'deny' } })
    win.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedLocalNavigation(url, [this.frontendPath])) { event.preventDefault(); this.openExternalUrl(url) }
    })
    win.once('ready-to-show', () => { entry.nativeReady = true; this.reveal(entry) })
    win.on('closed', () => {
      failOpen()
      if (this.entries.get(entry.groupId) === entry) this.entries.delete(entry.groupId)
    })
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload()
    })
    try { Promise.resolve(win.loadFile(this.frontendPath, { hash: '/consult' })).catch(() => { failOpen(); if (!win.isDestroyed()) win.close() }) }
    catch { failOpen(); if (!win.isDestroyed()) win.close() }
    return entry.opened
  }

  reveal(entry) {
    if (entry.presented || !entry.frontendReady || !entry.nativeReady || entry.window.isDestroyed()) return
    entry.presented = true
    clearTimeout(entry.openTimer)
    entry.window.show()
    entry.window.webContents.setBackgroundThrottling?.(true)
    entry.resolveOpen({ groupId: entry.groupId })
  }

  state(entry, snapshot = this.getWorkspace().snapshot()) {
    const groups = this.groups(entry.kind, snapshot)
    const group = groups.find(group => group.id === entry.groupId)
    const windowTitle = `${group?.name || entry.label} · ${entry.label} · Veil`
    if (group && entry.window?.setTitle && entry.windowTitle !== windowTitle) {
      entry.window.setTitle(windowTitle); entry.windowTitle = windowTitle
    }
    const agent = snapshot.agents.find(item => item.kind === entry.kind)
    return { kind: entry.kind, label: entry.label, groupId: entry.groupId, context: entry.context,
      title: group?.autoTitle?.state === 'pending' ? '' : group?.name || '',
      permissionMode: permissionModeFor(group, entry.kind),
      canSetPermission: entry.kind === 'workbuddy',
      ...(entry.kind === 'workbuddy' ? { workdir: group?.workdir || '' } : {}),
      imageSupport: this.imageSupport(entry.kind), draftAttachments: [...this.draftImages(entry.groupId).values()],
      attachmentTypes: Object.entries(this.attachmentSupport?.(entry.kind) || {}).filter(([, limit]) => Number(limit) > 0).map(([type]) => type),
      sourceName: snapshot.groups.find(group => group.id === entry.sourceGroupId)?.name || '',
      pinned: entry.pinned, canReference: snapshot.groups.some(group => group.id === entry.sourceGroupId),
      snapshot: {
        agents: agent ? [{ kind: entry.kind, label: entry.label, available: Boolean(agent.available), installed: Boolean(agent.installed) }] : [],
        groups: groups.map(({ id, name, directAgentKind, agentKinds, conversationType, allowWrite }) => ({ id, name, directAgentKind, agentKinds, conversationType, allowWrite })),
        messages: snapshot.messages.filter(message => message.groupId === entry.groupId),
        queuedMessages: (snapshot.queuedMessages || []).filter(item => item.groupId === entry.groupId),
        runs: (snapshot.runs || []).filter(run => run.groupId === entry.groupId),
        runningGroupIds: (snapshot.runningGroupIds || []).filter(id => id === entry.groupId),
        humanGates: (snapshot.humanGates || []).filter(gate => gate.groupId === entry.groupId
          || (snapshot.runs || []).some(run => run.groupId === entry.groupId && run.runId === gate.runId)),
      } }
  }

  trusted(entry) {
    return !entry.window.isDestroyed() && isTrustedLocalRenderer({ sender: entry.window.webContents,
      senderFrame: entry.window.webContents.mainFrame }, entry.window.webContents, this.frontendPath)
  }
  liveEntries() { return [...this.entries.values()] }
  publish(entry, snapshot) { if (this.trusted(entry)) entry.window.webContents.send('consultation:changed', this.state(entry, snapshot)) }
  broadcast(snapshot = this.getWorkspace().snapshot()) {
    for (const entry of this.liveEntries()) {
      if (!snapshot.groups.some(group => group.id === entry.groupId)) {
        if (!entry.window.isDestroyed()) entry.window.close()
      } else this.publish(entry, snapshot)
    }
  }
  runEvent(event) {
    for (const entry of this.liveEntries()) if (entry.groupId === event.groupId && this.trusted(entry)) {
      entry.window.webContents.send('consultation:run-event', event)
    }
  }
  closeAll() { for (const entry of this.liveEntries()) if (!entry.window.isDestroyed()) entry.window.close() }

  imageSupport(kind) {
    const support = this.attachmentSupport?.(kind) || {}
    const limit = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(32, Math.floor(Number(value)))) : 0
    return { limit: Math.max(limit(support.image), limit(support.file)), native: limit(support.image) > 0 }
  }

  draftImages(groupId) {
    if (!this.imageDrafts.has(groupId)) this.imageDrafts.set(groupId, new Map())
    return this.imageDrafts.get(groupId)
  }

  imageGroup(entry, groupId) {
    if (!identifier(groupId) || groupId !== entry.groupId || !this.groups(entry.kind).some(group => group.id === groupId)) fail('LOCAL_GROUP_NOT_FOUND')
    return groupId
  }

  assertImageAccess(entry, id, imagesOnly = true) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) fail('LOCAL_ATTACHMENT_ID_INVALID')
    const snapshot = this.getWorkspace().snapshot()
    // Access is limited to this window's selected conversation, including its unsent images.
    if (!this.draftImages(entry.groupId).has(id) && !snapshot.messages.some(message => message.groupId === entry.groupId
      && message.attachments?.some(attachment => attachment.id === id && (!imagesOnly || IMAGE_TYPES.has(attachment.mimeType))))) fail('DESKTOP_CLIENT_ACCESS_DENIED')
  }

  validateFiles(kind, files) {
    if (files.length > 32) fail('LOCAL_ATTACHMENT_COUNT_LIMIT')
    const support = this.attachmentSupport?.(kind) || {}, counts = new Map()
    for (const file of files) {
      const type = attachmentType(file.mimeType)
      const count = (counts.get(type) || 0) + 1; counts.set(type, count)
      const limit = Math.max(Number(support[type]) || 0, Number(support.file) || 0)
      if (!type || !limit) fail('LOCAL_ATTACHMENT_TYPE_UNSUPPORTED')
      if (count > limit) fail('LOCAL_ATTACHMENT_COUNT_LIMIT')
    }
  }

  async handleAttachment(entry, action, input) {
    if (!this.attachments) fail('LOCAL_ATTACHMENT_STORAGE_UNAVAILABLE')
    if (['attachment-preview', 'attachment-inspect', 'attachment-open'].includes(action)) {
      this.assertImageAccess(entry, input, false)
      if (action === 'attachment-preview') return this.attachments.preview(input)
      return this.attachments[action === 'attachment-inspect' ? 'inspect' : 'open'](input)
    }
    if (action === 'attachment-discard') return this.handleImage(entry, 'image-discard', input)
    if (!plain(input) || Object.keys(input).some(key => !['groupId', 'file'].includes(key))
      || (action === 'attachment-pick' && input.file !== undefined)) fail('CONSULTATION_INPUT_INVALID')
    const groupId = this.imageGroup(entry, input.groupId), drafts = this.draftImages(groupId)
    if (drafts.size >= 32) fail('LOCAL_ATTACHMENT_COUNT_LIMIT')
    let imported = [], truncated = false
    if (action === 'attachment-import') {
      imported = [this.attachments.importBuffer(input.file)]
    } else {
      const files = await (this.pickAttachments || this.pickImages)(entry.window)
      const capacity = Math.max(0, 32 - drafts.size)
      imported = this.attachments.importFiles(files.slice(0, capacity)); truncated = files.length > capacity
    }
    try {
      if (entry.window.isDestroyed() || entry.groupId !== groupId) fail('LOCAL_GROUP_NOT_FOUND')
      this.validateFiles(entry.kind, [...drafts.values(), ...imported])
    } catch (error) {
      this.attachments.discardUnreferenced(imported.map(file => file.id)); throw error
    }
    imported.forEach(file => drafts.set(file.id, imageMetadata(file)))
    return action === 'attachment-import' ? imported[0] : { attachments: imported, truncated }
  }

  async handleImage(entry, action, input) {
    if (!this.attachments) fail('LOCAL_ATTACHMENT_STORAGE_UNAVAILABLE')
    if (['image-preview', 'image-source'].includes(action)) {
      this.assertImageAccess(entry, input)
      if (action === 'image-preview') return this.attachments.preview(input)
      const { metadata, bytes } = this.attachments.availableStore().readWithMetadata(input)
      if (!IMAGE_TYPES.has(metadata.mimeType)) fail('LOCAL_ATTACHMENT_TYPE_UNSUPPORTED')
      return { ...imageMetadata(metadata), source: `data:${metadata.mimeType};base64,${bytes.toString('base64')}` }
    }
    if (action === 'image-discard') {
      if (!Array.isArray(input) || input.length > 32 || input.some(id => typeof id !== 'string')) fail('LOCAL_ATTACHMENT_REFERENCE_INVALID')
      const groups = [this.draftImages(entry.groupId)]
      if (input.some(id => !groups.some(drafts => drafts.has(id)) || this.sendingImages.has(id))) fail('DESKTOP_CLIENT_ACCESS_DENIED')
      const result = this.attachments.discardUnreferenced(input)
      for (const drafts of groups) for (const id of input) drafts.delete(id)
      return result
    }
    if (!plain(input) || Object.keys(input).some(key => !['groupId', 'image'].includes(key))
      || (action === 'image-pick' && input.image !== undefined)) fail('CONSULTATION_INPUT_INVALID')
    const groupId = this.imageGroup(entry, input.groupId), drafts = this.draftImages(groupId)
    const limit = this.imageSupport(entry.kind).limit
    if (!limit) fail('LOCAL_AGENT_IMAGE_UNSUPPORTED')
    if (drafts.size >= limit) fail('LOCAL_ATTACHMENT_COUNT_LIMIT')
    let imported, truncated = false
    if (action === 'image-import') {
      if (!IMAGE_TYPES.has(input.image?.mimeType)) fail('LOCAL_ATTACHMENT_TYPE_UNSUPPORTED')
      if (input.image?.bytes?.byteLength > 8 * 1024 * 1024) fail('LOCAL_ATTACHMENT_TOO_LARGE')
      imported = [this.attachments.importBuffer(input.image)]
    } else {
      const filenames = await this.pickImages(entry.window)
      imported = this.attachments.importFiles(filenames.slice(0, Math.max(0, limit - drafts.size)))
      truncated = filenames.length > imported.length
    }
    if (imported.some(image => !IMAGE_TYPES.has(image.mimeType)) || drafts.size + imported.length > limit) {
      this.attachments.discardUnreferenced(imported.map(image => image.id)); fail('LOCAL_ATTACHMENT_TYPE_UNSUPPORTED')
    }
    imported.forEach(image => drafts.set(image.id, imageMetadata(image)))
    return action === 'image-import' ? imported[0] : { attachments: imported, truncated }
  }

  async handle(entry, action, input) {
    if (action.startsWith('attachment-')) return this.handleAttachment(entry, action, input)
    if (action.startsWith('image-')) return this.handleImage(entry, action, input)
    if (action === 'ready') {
      if (input !== undefined) fail('CONSULTATION_INPUT_INVALID')
      entry.frontendReady = true; this.reveal(entry); return true
    }
    const workspace = this.getWorkspace()
    if (action === 'get') return this.state(entry)
    if (action === 'close') { entry.window.close(); return true }
    if (action === 'pin') {
      if (typeof input !== 'boolean') fail('CONSULTATION_INPUT_INVALID')
      entry.pinned = input; entry.window.setAlwaysOnTop(input); return entry.pinned
    }
    if (action === 'context') { if (input !== false) fail('CONSULTATION_INPUT_INVALID'); entry.context = ''; this.publish(entry); return true }
    if (action === 'session') {
      if (!identifier(input) || !this.groups(entry.kind).some(group => group.id === input)) fail('LOCAL_GROUP_NOT_FOUND')
      return this.open({ kind: entry.kind, groupId: input, sourceGroupId: entry.sourceGroupId })
    }
    if (action === 'new') {
      if (input !== undefined) fail('CONSULTATION_INPUT_INVALID')
      const bounds = entry.window.getBounds?.()
      return this.open({ kind: entry.kind, sourceGroupId: entry.sourceGroupId, newSession: true,
        ...(bounds ? { point: { x: bounds.x + 80, y: bounds.y + 64 } } : {}) })
    }
    let group = this.groups(entry.kind).find(item => item.id === entry.groupId)
    if (!group) fail('LOCAL_GROUP_NOT_FOUND')
    if (action === 'permission-set') {
      if (entry.kind !== 'workbuddy' || !plain(input)
        || Object.keys(input).sort().join(',') !== 'groupId,mode'
        || input.groupId !== group.id || !['read-only', 'workspace-write'].includes(input.mode)) fail('CONSULTATION_INPUT_INVALID')
      if (workspace.isGroupBusy(group.id)) fail('LOCAL_GROUP_RUNNING')
      // Reuse persistence, session reset and notifications from the main chat.
      // This scoped endpoint accepts no other fields or working directories.
      workspace.updateGroup(group.id, { allowWrite: input.mode === 'workspace-write',
        agentPermissionModes: { workbuddy: input.mode } })
      this.publish(entry)
      return { groupId: group.id, permissionMode: permissionModeFor(group, entry.kind) }
    }
    if (action === 'models-get' || action === 'models-set') {
      if (!plain(input) || input.kind !== entry.kind || input.groupId !== group.id || !this.agentModels?.()) fail('CONSULTATION_INPUT_INVALID')
      return this.agentModels()[action === 'models-get' ? 'get' : 'set'](input)
    }
    if (action === 'open-main') { this.focusMain(group.id); return true }
    if (action === 'stop') {
      const run = workspace.snapshot().runs?.find(item => item.groupId === group.id)
      if (run) await workspace.stop(group.id, run.runId)
      return Boolean(run)
    }
    if (action === 'cancel-followup') {
      if (!plain(input) || Object.keys(input).some(key => !['id', 'restoreDraft'].includes(key))
        || typeof input.id !== 'string' || !/^followup-[a-f0-9-]{36}$/.test(input.id) || typeof input.restoreDraft !== 'boolean') fail('CONSULTATION_INPUT_INVALID')
      const result = workspace.followups.cancel(group.id, input.id)
      if (input.restoreDraft) result.attachments.forEach(image => this.draftImages(group.id).set(image.id, image))
      return result
    }
    if (action === 'steer') {
      if (!plain(input) || Object.keys(input).some(key => !['runId', 'text'].includes(key))
        || typeof input.runId !== 'string' || !identifier(input.runId) || typeof input.text !== 'string'
        || !input.text.trim() || input.text.length > 32000 || input.text.includes('\0')) fail('CONSULTATION_INPUT_INVALID')
      this.assertExecution(entry, group)
      return workspace.steer(group.id, input.runId, input.text.trim())
    }
    if (action === 'send' || action === 'enqueue') {
      if (!plain(input) || Object.keys(input).some(key => !(action === 'enqueue' ? ['text', 'includeContext', 'attachments', 'runId'] : ['text', 'includeContext', 'attachments']).includes(key))
        || typeof input.text !== 'string' || input.text.length > 32000
        || (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.length > 32))
        || (!input.text.trim() && !input.attachments?.length)
        || typeof input.includeContext !== 'boolean') fail('CONSULTATION_INPUT_INVALID')
      if (action === 'send' && workspace.isGroupBusy(group.id)) fail('LOCAL_GROUP_RUNNING')
      if (action === 'enqueue' && (!identifier(input.runId) || typeof workspace.followups?.enqueue !== 'function')) fail('LOCAL_FOLLOWUP_UNAVAILABLE')
      const linked = this.getLinkedSession?.(group.id)
      if (linked) {
        if (action === 'enqueue') fail('LOCAL_FOLLOWUP_UNAVAILABLE')
        const status = await linked.session.refresh(group.id)
        if (status.running) fail(linked.busyError)
        group = this.groups(entry.kind).find(item => item.id === entry.groupId)
        if (!group) fail('LOCAL_GROUP_NOT_FOUND')
        if (workspace.isGroupBusy(group.id)) fail('LOCAL_GROUP_RUNNING')
      }
      this.assertExecution(entry, group)
      const drafts = this.draftImages(group.id)
      const images = (input.attachments || []).map(ref => {
        if (!plain(ref) || Object.keys(ref).some(key => !['id', 'name', 'mimeType', 'size'].includes(key))
          || !drafts.has(ref.id) || this.sendingImages.has(ref.id)) fail('LOCAL_ATTACHMENT_REFERENCE_INVALID')
        return drafts.get(ref.id)
      })
      if (new Set(images.map(image => image.id)).size !== images.length) fail('LOCAL_ATTACHMENT_REFERENCE_INVALID')
      this.validateFiles(entry.kind, images)
      const context = input.includeContext ? entry.context : ''
      const text = context ? `${input.text.trim()}\n\n${context.split('\n').map(line => `> ${line}`).join('\n')}` : input.text.trim()
      images.forEach(image => this.sendingImages.add(image.id))
      try {
        const request = { groupId: group.id, text, targetKinds: [entry.kind], mode: 'manual', maxRounds: 1,
          ...(images.length ? { attachments: images } : {}) }
        if (action === 'enqueue') await workspace.followups.enqueue(request, input.runId)
        else await workspace.sendMessage(request)
        images.forEach(image => drafts.delete(image.id))
      } finally { images.forEach(image => this.sendingImages.delete(image.id)) }
      if (context && entry.context === context) { entry.context = ''; this.publish(entry) }
      return true
    }
    if (action === 'reference') {
      if (!identifier(input)) fail('CONSULTATION_INPUT_INVALID')
      const message = workspace.snapshot().messages.find(item => item.id === input && item.groupId === group.id && item.role === 'agent')
      if (!message?.content || message.content.length > 64000) fail('CONSULTATION_REPLY_UNAVAILABLE')
      if (!workspace.snapshot().groups.some(item => item.id === entry.sourceGroupId)) fail('LOCAL_GROUP_NOT_FOUND')
      this.referenceToMain({ groupId: entry.sourceGroupId, agent: entry.label, text: message.content })
      return true
    }
    fail('CONSULTATION_INPUT_INVALID')
  }

  assertExecution(entry, group) {
    if (!this.getWorkspace().snapshot().agents.some(agent => agent.kind === entry.kind && agent.available)) fail('LOCAL_AGENT_UNAVAILABLE')
    // WorkBuddy supports an explicit per-chat write opt-in. Other new
    // consultations retain their original read-only boundary.
    if (entry.readOnlyRequired && (group.allowWrite || Object.values(group.agentPermissionModes || {}).some(mode => mode !== 'read-only'))) {
      fail('CONSULTATION_READ_ONLY_REQUIRED')
    }
  }
}

module.exports = { ConsultationWindows, CONSULTATION_CHANNELS: CHANNELS }
