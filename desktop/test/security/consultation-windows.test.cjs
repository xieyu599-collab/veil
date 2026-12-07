const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { pathToFileURL } = require('node:url')
const { EventEmitter } = require('node:events')
const { ConsultationWindows } = require('../../src/shell/consultation-windows.cjs')
const { AttachmentStore } = require('../../src/attachments/attachment-store.cjs')
const { createAttachmentService } = require('../../src/attachments/attachment-service.cjs')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/R8AAAAASUVORK5CYII=', 'base64')
const imageInput = () => ({ name: 'screenshot.png', mimeType: 'image/png', bytes: Uint8Array.from(png) })

function fixture(t, settings = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-consultation-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const frontendPath = path.join(directory, 'index.html')
  const windows = [], handlers = new Map(), sent = [], stops = [], references = [], focus = []
  const state = { agents: [{ kind: 'codex', label: 'Codex', available: true, installed: true, token: 'never exposed' }, { kind: 'claude', available: true }],
    groups: [{ id: 'main', name: 'Main work', workdir: directory, allowWrite: true }],
    messages: [{ id: 'private', groupId: 'main', role: 'user', content: 'private main conversation' }], runs: [], runningGroupIds: [], humanGates: [] }
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.destroyed = false; this.showCount = 0; this.messages = []
      this.webContents = new EventEmitter()
      this.webContents.mainFrame = { processId: windows.length + 1, routingId: 1, url: '' }
      this.webContents.send = (channel, value) => this.messages.push({ channel, value })
      this.webContents.setWindowOpenHandler = callback => { this.openHandler = callback }
      this.webContents.reload = () => { this.reloaded = true }
      windows.push(this)
    }
    async loadFile(filename, options) {
      if (settings.failLoad) throw new Error('load failed')
      this.webContents.mainFrame.url = pathToFileURL(filename).href + '#' + options.hash
      if (settings.autoReady !== false) queueMicrotask(() => {
        this.emit('ready-to-show')
        void invoke(this, 'ready')
      })
    }
    isDestroyed() { return this.destroyed }
    show() { this.showCount++ }
    focus() { this.focused = true }
    close() { this.destroyed = true; this.emit('closed') }
    setAlwaysOnTop(value) { this.pinned = value }
  }
  let nextId = 0
  const workspace = {
    snapshot: () => state,
    createGroup: input => { const group = { ...input, id: `consult-${++nextId}` }; state.groups.unshift(group); return group },
    updateGroup: (id, patch) => Object.assign(state.groups.find(group => group.id === id), patch),
    isGroupBusy: id => state.runningGroupIds.includes(id),
    sendMessage: async input => { sent.push(input); return state },
    stop: async (...args) => { stops.push(args); return state },
  }
  const store = new AttachmentStore({ rootPath: path.join(directory, 'attachments') })
  const attachments = createAttachmentService({ getStore: () => store, getSnapshot: () => state,
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toDataURL: () => `data:image/png;base64,${png.toString('base64')}` }) } })
  const options = { attachments, attachmentSupport: kind => ({ image: kind === 'codex' ? 4 : 0, file: 32 }), pickImages: async () => [],
    readyTimeoutMs: settings.readyTimeoutMs, BrowserWindow: Window, screen: { getCursorScreenPoint: () => ({ x: 200, y: 200 }),
    getDisplayNearestPoint: () => ({ workArea: { x: -1600, y: 0, width: 1600, height: 900 } }) },
    frontendPath, preloadPath: 'preload.cjs', storagePath: path.join(directory, 'consultations.json'),
    getWorkspace: () => workspace, getMainWindow: () => null, defaultDirectory: () => directory,
    dark: () => true, icon: () => undefined, openExternalUrl: () => false,
    referenceToMain: value => references.push(value), focusMain: value => focus.push(value) }
  const manager = new ConsultationWindows(options)
  manager.register({ handle: (name, handler) => handlers.set(name, handler) })
  const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
  const invoke = (win, action, input) => handlers.get(`consultation:${action}`)(event(win), input)
  return { manager, options, state, windows, workspace, sent, stops, references, focus, event, invoke, handlers, store }
}

test('opens independent windows for the same Agent without starting an Agent', async t => {
  const f = fixture(t)
  assert.equal(f.windows.length, 0)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main', point: { x: -10, y: 899 } })
  const win = f.windows[0]
  assert.equal(win.options.x, -510); assert.equal(win.options.y, 190)
  assert.equal(win.options.show, false)
  assert.equal(win.options.parent, undefined)
  assert.equal(win.options.skipTaskbar, false)
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.equal(win.options.webPreferences.nodeIntegration, false)
  win.emit('ready-to-show'); assert.equal(win.showCount, 1)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  assert.equal(f.windows.length, 2); assert.equal(win.focused, undefined)
  assert.equal(f.sent.length, 0)
  assert.equal(f.state.groups.find(group => group.id !== 'main').allowWrite, false)
  assert.equal(f.state.groups.find(group => group.id !== 'main').autoTitle, true)
})

test('generic document drafts support inspection and sending while remaining scoped to their own window', async t => {
  const f = fixture(t)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const first = f.windows[0], second = f.windows[1], groupId = (await f.invoke(first, 'get')).groupId
  assert.ok((await f.invoke(first, 'get')).attachmentTypes.includes('file'))
  const file = await f.invoke(first, 'attachment-import', { groupId,
    file: { name: 'notes.md', mimeType: 'text/markdown', bytes: Buffer.from('# Verified content') } })
  assert.equal((await f.invoke(first, 'attachment-inspect', file.id)).text, '# Verified content')
  await assert.rejects(f.invoke(second, 'attachment-inspect', file.id), /ACCESS_DENIED/)
  await assert.rejects(f.invoke(first, 'attachment-import', { groupId, file: { path: 'C:/private' } }), /INPUT_INVALID/)
  await assert.rejects(f.invoke(first, 'send', { text: '', includeContext: false, attachments: [{ id: file.id, path: 'C:/private' }] }), /REFERENCE_INVALID/)
  f.workspace.sendMessage = async () => { throw new Error('send failed') }
  await assert.rejects(f.invoke(first, 'send', { text: '', includeContext: false, attachments: [{ id: file.id }] }), /send failed/)
  assert.equal((await f.invoke(first, 'get')).draftAttachments[0].id, file.id)
  f.workspace.sendMessage = async input => { f.sent.push(input); f.state.messages.push({ id: 'sent', groupId, attachments: input.attachments }) }
  await f.invoke(first, 'send', { text: '', includeContext: false, attachments: [{ id: file.id }] })
  assert.equal(f.sent[0].attachments[0].name, 'notes.md')
  assert.equal((await f.invoke(first, 'get')).draftAttachments.length, 0)
  assert.equal((await f.invoke(first, 'attachment-inspect', file.id)).status, 'ready')
  await assert.rejects(f.invoke(first, 'attachment-discard', [file.id]), /ACCESS_DENIED/)
})

test('file picker rejects stale groups and unsupported Agent document types without retaining drafts', async t => {
  const f = fixture(t)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0], groupId = (await f.invoke(win, 'get')).groupId
  f.manager.attachmentSupport = () => ({ image: 4 })
  await assert.rejects(f.invoke(win, 'attachment-import', { groupId,
    file: { name: 'notes.txt', mimeType: 'text/plain', bytes: Buffer.from('hello') } }), /TYPE_UNSUPPORTED/)
  assert.equal((await f.invoke(win, 'get')).draftAttachments.length, 0)
  f.manager.attachmentSupport = () => ({ file: 32 })
  let finish
  f.manager.pickAttachments = () => new Promise(resolve => { finish = resolve })
  const picking = f.invoke(win, 'attachment-pick', { groupId })
  win.close(); finish([])
  await assert.rejects(picking, /LOCAL_GROUP_NOT_FOUND/)
})

test('WorkBuddy write opt-in is scoped to its selected chat and supports return to read-only', async t => {
  const f = fixture(t)
  f.state.agents.push({ kind: 'workbuddy', label: 'WorkBuddy', available: true, installed: true })
  const first = await f.manager.open({ kind: 'workbuddy', sourceGroupId: 'main' })
  const second = await f.manager.open({ kind: 'workbuddy', sourceGroupId: 'main' })
  const win = f.windows[0], other = f.windows[1]
  const initial = await f.invoke(win, 'get')
  assert.equal(initial.permissionMode, 'read-only'); assert.equal(initial.canSetPermission, true)
  assert.equal(initial.workdir, f.state.groups.find(group => group.id === first.groupId).workdir)
  const patch = { groupId: first.groupId, mode: 'workspace-write' }
  await assert.rejects(f.invoke(other, 'permission-set', patch), /INPUT_INVALID/)
  await assert.rejects(f.invoke(win, 'permission-set', { ...patch, mode: 'full-access' }), /INPUT_INVALID/)
  await assert.rejects(f.invoke(win, 'permission-set', { ...patch, workdir: 'C:/private' }), /INPUT_INVALID/)
  await assert.rejects(f.invoke(win, 'permission-set', { mode: 'workspace-write' }), /INPUT_INVALID/)
  const value = await f.invoke(win, 'permission-set', patch)
  assert.equal(value.permissionMode, 'workspace-write')
  assert.equal((await f.invoke(other, 'get')).permissionMode, 'read-only')
  assert.equal(f.state.groups.find(group => group.id === second.groupId).allowWrite, false)
  await f.invoke(win, 'send', { text: 'Edit a file', includeContext: false })
  assert.equal(f.sent.length, 1)
  f.state.runningGroupIds.push(first.groupId)
  await assert.rejects(f.invoke(win, 'permission-set', { ...patch, mode: 'read-only' }), /LOCAL_GROUP_RUNNING/)
  assert.equal((await f.invoke(win, 'get')).permissionMode, 'workspace-write')
  f.state.runningGroupIds = []
  await f.invoke(win, 'permission-set', { ...patch, mode: 'read-only' })
  assert.equal((await f.invoke(win, 'get')).permissionMode, 'read-only')
  // Main window edits use the same group, without leaving a stale auxiliary guard.
  f.workspace.updateGroup(first.groupId, { allowWrite: true, agentPermissionModes: { workbuddy: 'workspace-write' } })
  f.manager.broadcast()
  assert.equal(win.messages.at(-1).value.permissionMode, 'workspace-write')
  await f.invoke(win, 'send', { text: 'Continue', includeContext: false })
  win.close(); await f.manager.open({ kind: 'workbuddy', groupId: first.groupId })
  assert.equal((await f.invoke(f.windows.at(-1), 'get')).permissionMode, 'workspace-write')
})

test('permission changes reject other Agents and forged frames and preserve state after save errors', async t => {
  const f = fixture(t)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0], groupId = (await f.invoke(win, 'get')).groupId
  await assert.rejects(f.invoke(win, 'permission-set', { groupId, mode: 'workspace-write' }), /INPUT_INVALID/)
  assert.equal((await f.invoke(win, 'get')).canSetPermission, false)
  assert.throws(() => f.handlers.get('consultation:permission-set')({ sender: win.webContents,
    senderFrame: { ...win.webContents.mainFrame, routingId: 999 } }, { groupId, mode: 'workspace-write' }), /ACCESS_DENIED/)
  f.state.agents.push({ kind: 'workbuddy', available: true })
  const opened = await f.manager.open({ kind: 'workbuddy', sourceGroupId: 'main' }), wb = f.windows[1]
  f.workspace.updateGroup = () => { throw new Error('save failed') }
  await assert.rejects(f.invoke(wb, 'permission-set', { groupId: opened.groupId, mode: 'workspace-write' }), /save failed/)
  assert.equal((await f.invoke(wb, 'get')).permissionMode, 'read-only')
})

test('model controls in an auxiliary window are confined to its own conversation and Agent', async t => {
  const f = fixture(t)
  const calls = []
  f.manager.agentModels = () => ({ get: async query => { calls.push(query); return { source: 'online' } }, set: async query => { calls.push(query); return { source: 'local' } } })
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0], groupId = f.state.groups.find(group => group.id !== 'main').id
  assert.equal((await f.invoke(win, 'models-get', { kind: 'codex', groupId })).source, 'online')
  await assert.rejects(f.invoke(win, 'models-get', { kind: 'codex', groupId: 'main' }), /CONSULTATION_INPUT_INVALID/)
  await assert.rejects(f.invoke(win, 'models-set', { kind: 'hermes', groupId, mode: 'local' }), /CONSULTATION_INPUT_INVALID/)
  assert.equal(calls.length, 1)
})

test('opens main-created history by identity, preserves its active run and focuses its existing window', async t => {
  const f = fixture(t)
  f.state.groups.push({ id: 'old-chat', name: 'Explain the project', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], allowWrite: true })
  f.state.messages.push({ id: 'saved-answer', groupId: 'old-chat', role: 'agent', content: 'Saved history' })
  f.state.runs.push({ groupId: 'old-chat', runId: 'still-running' }); f.state.runningGroupIds.push('old-chat')
  const original = JSON.stringify(f.state)
  const opened = await f.manager.open({ kind: 'codex', groupId: 'old-chat', selection: 'Unrelated selected text' })
  const win = f.windows[0], state = await f.invoke(win, 'get')
  assert.equal(opened.groupId, 'old-chat')
  assert.equal(state.snapshot.messages[0].content, 'Saved history')
  assert.equal(state.snapshot.runs[0].runId, 'still-running')
  assert.equal(state.permissionMode, 'workspace-write')
  assert.equal(state.context, ''); assert.equal(state.canReference, false)
  await f.manager.open({ kind: 'codex', groupId: 'old-chat' })
  assert.equal(f.windows.length, 1); assert.equal(win.focused, true)
  assert.equal(JSON.stringify(f.state), original)
  assert.equal(f.sent.length, 0); assert.equal(f.stops.length, 0)
  await assert.rejects(f.manager.open({ kind: 'claude', groupId: 'old-chat' }), /GROUP_NOT_FOUND/)
  await assert.rejects(f.manager.open({ kind: 'codex', groupId: 'main' }), /GROUP_NOT_FOUND/)
  await assert.rejects(f.manager.open({ kind: 'codex', groupId: 'missing' }), /GROUP_NOT_FOUND/)
})

test('continues existing write-enabled history without changing permissions and keeps new consultations read-only', async t => {
  const f = fixture(t)
  const group = { id: 'writable', name: 'Implement changes', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'],
    allowWrite: true, agentPermissionModes: { codex: 'full-access' } }
  f.state.groups.push(group)
  const before = JSON.stringify(group)
  await f.manager.open({ kind: 'codex', groupId: group.id })
  const first = f.windows[0]
  assert.equal((await f.invoke(first, 'get')).permissionMode, 'full-access')
  await f.invoke(first, 'send', { text: 'Continue', includeContext: true })
  assert.equal(f.sent[0].groupId, group.id)
  assert.equal(JSON.stringify(group), before)
  const fresh = await f.invoke(first, 'new'), other = f.windows[1]
  assert.notEqual(fresh.groupId, group.id)
  assert.equal(f.state.groups.find(row => row.id === fresh.groupId).allowWrite, false)
  await f.invoke(other, 'session', group.id)
  assert.equal(f.windows.length, 2, 'history focuses its existing owner')
  assert.equal((await f.invoke(other, 'get')).groupId, fresh.groupId)
  f.state.groups.find(row => row.id === fresh.groupId).allowWrite = true
  await assert.rejects(f.invoke(other, 'send', { text: 'Do not escalate', includeContext: false }), /READ_ONLY_REQUIRED/)
})

test('unavailable Agents can show existing history but cannot execute or create new chats', async t => {
  const f = fixture(t)
  f.state.agents[0].available = false
  f.state.groups.push({ id: 'offline', name: 'Old chat', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], allowWrite: false })
  await f.manager.open({ kind: 'codex', groupId: 'offline' })
  await assert.rejects(f.invoke(f.windows[0], 'send', { text: 'Continue', includeContext: false }), /AGENT_UNAVAILABLE/)
  await assert.rejects(f.invoke(f.windows[0], 'new'), /AGENT_UNAVAILABLE/)
  assert.equal(f.sent.length, 0)
})

test('native linked chats check external activity before sending and never enqueue an unrelated CLI run', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex' }), win = f.windows[0]
  const calls = []
  let running = true
  f.manager.getLinkedSession = id => ({ busyError: 'LOCAL_CODEX_DESKTOP_BUSY', session: { refresh: async group => {
    calls.push([id, group]); return { running }
  } } })
  f.workspace.followups = { enqueue: async () => { throw Error('must not enqueue') } }
  await assert.rejects(f.invoke(win, 'send', { text: 'Continue', includeContext: false }), /DESKTOP_BUSY/)
  await assert.rejects(f.invoke(win, 'enqueue', { text: 'Continue', includeContext: false, runId: 'external' }), /FOLLOWUP_UNAVAILABLE/)
  running = false
  await f.invoke(win, 'send', { text: 'Continue', includeContext: false })
  assert.deepEqual(calls, [[groupId, groupId], [groupId, groupId]])
  assert.equal(f.sent.length, 1)
})

test('imports actual image bytes, sends image-only messages, and retains saved image access after reopening', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex' })
  const win = f.windows[0]
  const image = await f.invoke(win, 'image-import', { groupId, image: imageInput() })
  assert.equal(image.previewDataUrl.startsWith('data:image/png;base64,'), true)
  assert.deepEqual(f.store.read(image.id), png)
  const { source } = await f.invoke(win, 'image-source', image.id)
  assert.deepEqual(Buffer.from(source.split(',')[1], 'base64'), png)
  assert.equal((await f.invoke(win, 'get')).draftAttachments.length, 1)
  await f.invoke(win, 'send', { text: '', includeContext: false, attachments: [{ ...image, previewDataUrl: undefined }].map(({ previewDataUrl, ...ref }) => ref) })
  assert.deepEqual(f.sent[0].attachments.map(value => value.id), [image.id])
  assert.equal(f.sent[0].text, '')
  assert.equal((await f.invoke(win, 'get')).draftAttachments.length, 0)
  f.state.messages.push({ id: 'sent-image', groupId, role: 'user', content: '', attachments: f.sent[0].attachments })
  win.close()
  await f.manager.open({ kind: 'codex' })
  assert.equal((await f.invoke(f.windows[1], 'image-preview', image.id)).id, image.id)
  assert.deepEqual(f.store.read(image.id), png)
})

test('image access rejects other Agents, other sessions, forged paths, non-images and unowned send references', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex' })
  await f.manager.open({ kind: 'claude' })
  const first = f.windows[0], other = f.windows[1]
  const image = await f.invoke(first, 'image-import', { groupId, image: imageInput() })
  await assert.rejects(f.invoke(other, 'image-source', image.id), /ACCESS_DENIED/)
  await assert.rejects(f.invoke(other, 'image-discard', [image.id]), /ACCESS_DENIED/)
  await assert.rejects(f.invoke(other, 'send', { text: '', includeContext: false, attachments: [{ id: image.id }] }), /REFERENCE_INVALID/)
  await assert.rejects(f.invoke(first, 'image-import', { groupId: 'main', image: imageInput() }), /GROUP_NOT_FOUND/)
  await assert.rejects(f.invoke(first, 'image-import', { groupId, image: { ...imageInput(), mimeType: 'text/plain' } }), /TYPE_UNSUPPORTED/)
  await assert.rejects(f.invoke(first, 'send', { text: '', includeContext: false, attachments: [{ id: image.id, path: 'C:/private' }] }), /REFERENCE_INVALID/)
  await assert.rejects(f.invoke(first, 'image-source', '../private'), /ID_INVALID/)
  await f.invoke(first, 'new')
  await assert.rejects(f.invoke(f.windows[2], 'image-preview', image.id), /ACCESS_DENIED/)
  assert.equal((await f.invoke(first, 'get')).draftAttachments[0].id, image.id)
  await f.invoke(first, 'image-discard', [image.id])
  assert.equal((await f.invoke(first, 'get')).draftAttachments.length, 0)
  assert.throws(() => f.store.read(image.id))
})

test('failed sends preserve image drafts and an in-flight send cannot lose its image bytes', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex' })
  const win = f.windows[0], image = await f.invoke(win, 'image-import', { groupId, image: imageInput() })
  let rejectSend
  f.workspace.sendMessage = () => new Promise((_, reject) => { rejectSend = reject })
  const sent = f.invoke(win, 'send', { text: 'Read this', includeContext: false, attachments: [{ id: image.id }] })
  await assert.rejects(f.invoke(win, 'image-discard', [image.id]), /ACCESS_DENIED/)
  rejectSend(new Error('NATIVE_AGENT_FAILED'))
  await assert.rejects(sent, /NATIVE_AGENT_FAILED/)
  assert.equal((await f.invoke(win, 'get')).draftAttachments[0].id, image.id)
  assert.deepEqual(f.store.read(image.id), png)
  win.close(); await f.manager.open({ kind: 'codex' })
  assert.equal((await f.invoke(f.windows[1], 'get')).draftAttachments[0].id, image.id)
})

test('file-based Agents receive genuine image attachments without pretending native vision support', async t => {
  const f = fixture(t)
  f.state.agents.push({ kind: 'workbuddy', available: true })
  const { groupId } = await f.manager.open({ kind: 'workbuddy' })
  const win = f.windows[0]
  assert.deepEqual((await f.invoke(win, 'get')).imageSupport, { native: false, limit: 32 })
  const image = await f.invoke(win, 'image-import', { groupId, image: imageInput() })
  await f.invoke(win, 'send', { text: 'Inspect the image', includeContext: false, attachments: [{ id: image.id }] })
  assert.equal(f.sent[0].attachments[0].mimeType, 'image/png')
  assert.deepEqual(f.store.resolve(f.sent[0].attachments).map(file => fs.readFileSync(file.path)), [png])
  f.manager.attachmentSupport = () => ({})
  await assert.rejects(f.invoke(win, 'image-import', { groupId, image: imageInput() }), /IMAGE_UNSUPPORTED/)
})

test('follow-ups and active instructions stay scoped to the consultation session', async t => {
  const f = fixture(t), queued = [], cancelled = [], steered = []
  const { groupId } = await f.manager.open({ kind: 'codex' }), win = f.windows[0]
  f.state.runningGroupIds.push(groupId)
  f.workspace.followups = {
    enqueue: async (request, runId) => { queued.push({ request, runId }); return 'followup-id' },
    cancel: (group, id) => { cancelled.push({ group, id }); return { text: 'Pending', attachments: [] } },
  }
  f.workspace.steer = async (...args) => { steered.push(args); return true }
  await f.invoke(win, 'enqueue', { text: 'Next question', includeContext: false, runId: 'run-one' })
  assert.equal(queued[0].request.groupId, groupId)
  assert.deepEqual(queued[0].request.targetKinds, ['codex'])
  await assert.rejects(f.invoke(win, 'enqueue', { text: 'Bad', includeContext: false, runId: 'run-one', groupId: 'main' }), /INPUT_INVALID/)
  const id = 'followup-12345678-1234-1234-1234-123456789abc'
  await f.invoke(win, 'cancel-followup', { id, restoreDraft: false })
  assert.deepEqual(cancelled, [{ group: groupId, id }])
  await f.invoke(win, 'steer', { runId: 'run-one', text: 'Check this first' })
  assert.deepEqual(steered, [[groupId, 'run-one', 'Check this first']])
  f.state.groups.find(group => group.id === groupId).allowWrite = true
  await assert.rejects(f.invoke(win, 'enqueue', { text: 'Next', includeContext: false, runId: 'run-one' }), /READ_ONLY_REQUIRED/)
  await assert.rejects(f.invoke(win, 'steer', { runId: 'run-one', text: 'Next' }), /READ_ONLY_REQUIRED/)
})

test('image picker enforces capacity, rejects non-images, and validates import sizes', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex' })
  const win = f.windows[0], file = path.join(f.store.rootPath, 'selected.png')
  fs.writeFileSync(file, png)
  f.manager.attachmentSupport = () => ({ image: 1 })
  f.manager.pickImages = async () => [file, file]
  const picked = await f.invoke(win, 'image-pick', { groupId })
  assert.equal(picked.attachments.length, 1); assert.equal(picked.truncated, true)
  await assert.rejects(f.invoke(win, 'image-import', { groupId, image: imageInput() }), /COUNT_LIMIT/)
  await f.invoke(win, 'image-discard', [picked.attachments[0].id])
  const text = path.join(f.store.rootPath, 'not-image.txt')
  fs.writeFileSync(text, 'This is a text file')
  f.manager.pickImages = async () => [text]
  await assert.rejects(f.invoke(win, 'image-pick', { groupId }), /TYPE_UNSUPPORTED/)
  assert.equal((await f.invoke(win, 'get')).draftAttachments.length, 0)
  await assert.rejects(f.invoke(win, 'image-import', { groupId, image: { ...imageInput(), bytes: new Uint8Array(8 * 1024 * 1024 + 1) } }), /TOO_LARGE/)
})

test('waits for each native frame and usable renderer before completing concurrent drops', async t => {
  const f = fixture(t, { autoReady: false })
  let finished = false
  const opened = f.manager.open({ kind: 'codex', sourceGroupId: 'main' }).then(value => { finished = true; return value })
  const duplicate = f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0]
  await f.invoke(win, 'ready')
  await Promise.resolve()
  assert.equal(finished, false)
  assert.equal(win.showCount, 0)
  assert.equal(f.windows.length, 2)
  win.emit('ready-to-show')
  await opened
  assert.equal(win.showCount, 1)
  const second = f.windows[1]
  await f.invoke(second, 'ready'); second.emit('ready-to-show')
  assert.notDeepEqual(await duplicate, await opened)
  await f.invoke(win, 'ready')
  assert.equal(win.showCount, 1, 'repeated renderer readiness cannot show the window twice')
  await assert.rejects(f.invoke(win, 'ready', { script: 'anything' }), /INPUT_INVALID/)
  assert.equal(f.sent.length, 0)
})

test('native first paint alone cannot reveal an uninitialized consultation', async t => {
  const f = fixture(t, { autoReady: false })
  let finished = false
  const opened = f.manager.open({ kind: 'codex' }).then(value => { finished = true; return value })
  const win = f.windows[0]
  win.emit('ready-to-show')
  await Promise.resolve()
  assert.equal(finished, false)
  assert.equal(win.showCount, 0)
  await f.invoke(win, 'get')
  assert.equal(win.showCount, 0)
  await f.invoke(win, 'ready')
  await opened
  assert.equal(win.showCount, 1)
})

test('failed, closed or timed out initial windows release pending opens and can be retried', async t => {
  const failed = fixture(t, { failLoad: true })
  await assert.rejects(failed.manager.open({ kind: 'codex' }), /WINDOW_UNAVAILABLE/)
  assert.equal(failed.manager.entries.size, 0)
  const closed = fixture(t, { autoReady: false })
  const pending = closed.manager.open({ kind: 'codex' })
  closed.windows[0].close()
  await assert.rejects(pending, /WINDOW_UNAVAILABLE/)
  assert.equal(closed.manager.entries.size, 0)
  const expired = fixture(t, { autoReady: false, readyTimeoutMs: 15 })
  await assert.rejects(expired.manager.open({ kind: 'codex' }), /WINDOW_UNAVAILABLE/)
  assert.equal(expired.windows[0].destroyed, true)
  assert.equal(expired.manager.entries.size, 0)
})

test('opening a consultation reuses one workspace snapshot before the renderer requests its scoped state', async t => {
  const f = fixture(t)
  let snapshots = 0
  const snapshot = f.workspace.snapshot
  f.workspace.snapshot = () => { snapshots++; return snapshot() }
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  assert.equal(snapshots, 1)
  await f.manager.open({ kind: 'claude', sourceGroupId: 'main' }, snapshot())
  assert.equal(snapshots, 1, 'a trusted main-process snapshot is reused without cloning the workspace again')
})

test('scopes data and execution to the registered Agent and rejects forged frames and cross-session IDs', async t => {
  const f = fixture(t)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0], result = await f.invoke(win, 'get')
  assert.equal(result.snapshot.messages.length, 0)
  assert.equal(result.snapshot.groups.length, 1)
  assert.equal('token' in result.snapshot.agents[0], false)
  assert.equal('workdir' in result.snapshot.groups[0], false)
  for (const handler of f.handlers.values()) {
    assert.throws(() => handler({ sender: win.webContents, senderFrame: { ...win.webContents.mainFrame, routingId: 999 } }), /ACCESS_DENIED/)
  }
  await assert.rejects(f.invoke(win, 'session', 'main'), /GROUP_NOT_FOUND/)
  await assert.rejects(f.invoke(win, 'send', { text: 'Help', includeContext: false, groupId: 'main' }), /INPUT_INVALID/)
  await assert.rejects(f.invoke(win, 'reference', 'private'), /REPLY_UNAVAILABLE/)
  win.webContents.mainFrame.url = 'https://example.com'
  assert.throws(() => f.invoke(win, 'get'), /ACCESS_DENIED/)
})

test('sends selected context explicitly with fixed read-only targets and never returns the full workspace', async t => {
  const f = fixture(t)
  await f.manager.open({ kind: 'codex', sourceGroupId: 'main', selection: 'Selected paragraph' })
  const win = f.windows[0]
  assert.equal(f.sent.length, 0)
  assert.equal(await f.invoke(win, 'send', { text: 'Explain it', includeContext: true }), true)
  assert.equal(f.sent[0].text, 'Explain it\n\n> Selected paragraph')
  assert.deepEqual(f.sent[0].targetKinds, ['codex'])
  assert.notEqual(f.sent[0].groupId, 'main')
  assert.equal((await f.invoke(win, 'get')).context, '')
  f.state.groups.find(group => group.id === f.sent[0].groupId).allowWrite = true
  await assert.rejects(f.invoke(win, 'send', { text: 'Write now', includeContext: false }), /READ_ONLY_REQUIRED/)
})

test('closing releases the renderer and reopening restores records while an existing run continues', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  f.state.messages.push({ id: 'answer', groupId, role: 'agent', content: 'Saved answer' })
  f.state.runs.push({ groupId, runId: 'active', agentRuns: [] }); f.state.runningGroupIds.push(groupId)
  await f.invoke(f.windows[0], 'close')
  assert.equal(f.manager.entries.size, 0); assert.equal(f.stops.length, 0)
  const reloaded = new ConsultationWindows(f.options)
  reloaded.register({ handle: (name, handler) => f.handlers.set(name, handler) })
  await reloaded.open({ kind: 'codex', groupId })
  assert.equal(reloaded.state(reloaded.entries.get(groupId)).groupId, groupId)
  assert.equal(reloaded.state(reloaded.entries.get(groupId)).snapshot.messages[0].content, 'Saved answer')
  assert.deepEqual(f.state.runningGroupIds, [groupId])
})

test('references only a saved answer to the source draft and keeps new sessions distinct', async t => {
  const f = fixture(t)
  const { groupId } = await f.manager.open({ kind: 'codex', sourceGroupId: 'main' })
  const win = f.windows[0]
  f.state.messages.push({ id: 'answer', groupId, role: 'agent', content: 'A second opinion' })
  await f.invoke(win, 'reference', 'answer')
  assert.deepEqual(f.references, [{ groupId: 'main', agent: 'Codex', text: 'A second opinion' }])
  assert.equal(f.sent.length, 0)
  const next = await f.invoke(win, 'new')
  assert.notEqual(next.groupId, groupId)
  assert.equal((await f.invoke(win, 'get')).snapshot.messages.length, 1)
  await f.invoke(win, 'pin', true); assert.equal(win.pinned, true)
  await f.invoke(win, 'open-main'); assert.deepEqual(f.focus, [groupId])
})

test('routes run events only to the matching live window and stops only its active run', async t => {
  const f = fixture(t)
  const first = await f.manager.open({ kind: 'codex' })
  await f.manager.open({ kind: 'claude' })
  f.windows.forEach(win => { win.messages = [] })
  f.manager.runEvent({ groupId: first.groupId, delta: 'Hello' })
  assert.equal(f.windows[0].messages.length, 1); assert.equal(f.windows[1].messages.length, 0)
  f.state.runs.push({ groupId: first.groupId, runId: 'first-run' })
  assert.equal(await f.invoke(f.windows[0], 'stop'), true)
  assert.deepEqual(f.stops, [[first.groupId, 'first-run']])
  assert.equal(await f.invoke(f.windows[1], 'stop'), false)
})

test('restores the last selected session and keeps histories beyond one hundred sessions accessible', async t => {
  const f = fixture(t)
  const first = await f.manager.open({ kind: 'codex' })
  for (let n = 0; n < 101; n++) await f.invoke(f.windows[0], 'new')
  const state = await f.invoke(f.windows[0], 'get')
  assert.equal(state.snapshot.groups.length, 102)
  assert.equal(new Set(state.snapshot.groups.map(group => group.name)).size, 102)
  await f.invoke(f.windows[0], 'close')
  const restored = new ConsultationWindows(f.options)
  restored.register({ handle: (name, handler) => f.handlers.set(name, handler) })
  assert.equal((await restored.open({ kind: 'codex', groupId: first.groupId })).groupId, first.groupId)
  assert.equal(restored.state(restored.entries.get(first.groupId)).snapshot.groups.length, 102)
})

test('rejects unavailable Agents, malformed inputs and bounds context before opening a window', async t => {
  const f = fixture(t)
  for (const input of [{ kind: 'codex', selection: 'a'.repeat(16001) }, { kind: 'codex', point: { x: NaN, y: 1 } },
    { kind: 'codex', sourceGroupId: 'main', executable: 'bad' }, { kind: '__proto__' }]) {
    await assert.rejects(f.manager.open(input), /INPUT_INVALID/)
  }
  await assert.rejects(f.manager.open({ kind: 'missing' }), /AGENT_UNAVAILABLE/)
  await assert.rejects(f.manager.open({ kind: 'codex', sourceGroupId: 'missing' }), /GROUP_NOT_FOUND/)
  assert.equal(f.windows.length, 0)
})
