const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')

function loadPreload(protocol, hash = '') {
  const invocations = []
  const listeners = new Map()
  let exposedName
  let exposed
  const electron = {
    webUtils: { getPathForFile: file => { if (file?.nativePath) return file.nativePath; throw new Error('not a native File') } },
    contextBridge: {
      exposeInMainWorld: (name, value) => { exposedName = name; exposed = value },
    },
    ipcRenderer: {
      invoke: (channel, ...args) => {
        invocations.push({ channel, args })
        return Promise.resolve({ configured: true })
      },
      on: (channel, listener) => listeners.set(channel, listener),
      removeListener: (channel, listener) => {
        if (listeners.get(channel) === listener) listeners.delete(channel)
      },
      send: () => {},
    },
  }
  const originalLoad = Module._load
  const originalWindow = global.window
  const originalLocation = global.location
  const originalLocalStorage = global.localStorage
  const originalSetInterval = global.setInterval
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') return electron
    return originalLoad.call(this, request, parent, isMain)
  }
  global.window = { addEventListener: () => {} }
  global.location = { protocol, hash }
  global.localStorage = { getItem: () => '' }
  global.setInterval = () => 0
  const filename = require.resolve('../../src/preload.cjs')
  delete require.cache[filename]
  try {
    require(filename)
  } finally {
    Module._load = originalLoad
    global.window = originalWindow
    global.location = originalLocation
    global.localStorage = originalLocalStorage
    global.setInterval = originalSetInterval
    delete require.cache[filename]
  }
  return { api: exposed, exposedName, invocations, listeners }
}

test('personal memory exposes fixed local operations without arbitrary URLs or file targets', async () => {
  const { api, invocations } = loadPreload('file:')
  assert.equal(Object.isFrozen(api.personalMemory), true)
  assert.equal(loadPreload('https:').api.personalMemory, undefined)
  assert.equal(loadPreload('file:', '#/consult').api.personalMemory, undefined)
  await api.personalMemory.get('ignored')
  await api.personalMemory.catalog('https://remote.invalid')
  await api.personalMemory.openFolder('C:/unrestricted')
  assert.deepEqual(invocations, [
    { channel: 'personal-memory:get', args: [] },
    { channel: 'personal-memory:catalog', args: [] },
    { channel: 'personal-memory:open-folder', args: [] },
  ])
})

test('SFTP exposes only named operations to the local main renderer and keeps dropped paths in preload', async () => {
  const { api, invocations, listeners } = loadPreload('file:')
  assert.equal(Object.isFrozen(api.sftp), true)
  assert.equal(loadPreload('https:').api.sftp, undefined)
  assert.equal(loadPreload('file:', '#/consult').api.sftp, undefined)
  assert.equal(api.sftp.exec, undefined)
  await api.sftp.open('server1'); await api.sftp.list('session1', '/home/user')
  await api.sftp.drop('session1', '/home/user', [{ nativePath: 'C:\\User\\file.md' }])
  await assert.rejects(api.sftp.drop('session1', '/home/user', [{ name: 'synthetic.md' }]), /SFTP_INVALID/)
  assert.deepEqual(invocations, [
    { channel: 'sftp:open', args: ['server1'] },
    { channel: 'sftp:list', args: ['session1', '/home/user', 0] },
    { channel: 'sftp:drop', args: ['session1', '/home/user', ['C:\\User\\file.md']] },
  ])
  const events = [], off = api.sftp.onEvent(event => events.push(event))
  listeners.get('sftp:event')({}, { type: 'transfer', task: { id: 'test' } })
  assert.equal(events.length, 1); off(); assert.equal(listeners.has('sftp:event'), false)
})

test('removed Doubao Work client actions are absent from every renderer preload', () => {
  for (const location of [['file:'], ['https:'], ['file:', '#/consult']]) {
    const { api, invocations } = loadPreload(...location)
    assert.equal(Object.hasOwn(api, 'doubaoWork'), false)
    assert.equal(invocations.some(({ channel }) => channel.startsWith('doubao-work:')), false)
  }
})

test('startup readiness is a fixed local-main action and the managed flag comes from main', async () => {
  const originalArgv = process.argv
  try {
    process.argv = [...originalArgv, '--veil-startup-managed']
    const { api, invocations } = loadPreload('file:')
    assert.equal(Object.isFrozen(api.startup), true)
    assert.equal(api.startup.managed, true)
    await api.startup.ready('ignored')
    assert.deepEqual(invocations, [{ channel: 'local-startup:ready', args: [] }])
    assert.equal(loadPreload('https:').api.startup, undefined)
    assert.equal(loadPreload('file:', '#/consult').api.startup, undefined)
    process.argv = originalArgv.filter(arg => arg !== '--veil-startup-managed')
    assert.equal(loadPreload('file:').api.startup.managed, false)
  } finally { process.argv = originalArgv }
})

test('consultation preload exposes scoped chat controls without main workspace or credentials', async () => {
  const { api, invocations, listeners } = loadPreload('file:', '#/consult')
  assert.deepEqual(Object.keys(api).sort(), ['clipboard', 'consultation', 'isDesktop', 'localOnly', 'platform'])
  assert.equal(api.localWorkspace, undefined)
  assert.equal(api.codexAccount, undefined)
  assert.equal(api.consultation.open, undefined)
  assert.equal(typeof api.consultation.ready, 'function')
  assert.equal(typeof api.consultation.enqueue, 'function')
  assert.equal(typeof api.consultation.cancelFollowup, 'function')
  await api.consultation.send({ text: 'Question', includeContext: false })
  assert.deepEqual(invocations[0], { channel: 'consultation:send', args: [{ text: 'Question', includeContext: false }] })
  await api.consultation.ready()
  assert.deepEqual(invocations[1], { channel: 'consultation:ready', args: [] })
  const events = []
  const unsubscribe = api.consultation.onRunEvent(event => events.push(event))
  listeners.get('consultation:run-event')({}, { delta: 'Hello' })
  assert.deepEqual(events, [{ delta: 'Hello' }])
  unsubscribe()
  assert.equal(listeners.has('consultation:run-event'), false)
  const main = loadPreload('file:').api
  assert.deepEqual(Object.keys(main.consultation), ['open', 'onReference'])
  assert.equal(main.consultation.send, undefined)
})

test('clipboard exposes only validated text writes in local main and consultation windows', async () => {
  for (const hash of ['', '#/consult']) {
    const { api, invocations } = loadPreload('file:', hash)
    assert.deepEqual(Object.keys(api.clipboard), ['writeText'])
    assert.equal(Object.isFrozen(api.clipboard), true)
    await api.clipboard.writeText('中文\n  exact text\n')
    assert.deepEqual(invocations, [{ channel: 'local-clipboard:write-text', args: ['中文\n  exact text\n'] }])
    for (const value of [null, {}, 1, 'x'.repeat(2 * 1024 * 1024 + 1)]) {
      await assert.rejects(api.clipboard.writeText(value), /LOCAL_CLIPBOARD_TEXT_INVALID/)
    }
    assert.equal(invocations.length, 1)
  }
})

test('consultation permission changes use a scoped endpoint without exposing workspace mutations', async () => {
  const { api, invocations } = loadPreload('file:', '#/consult')
  await api.consultation.setPermission({ groupId: 'session', mode: 'workspace-write' })
  assert.deepEqual(invocations, [{ channel: 'consultation:permission-set', args: [{ groupId: 'session', mode: 'workspace-write' }] }])
  assert.equal(api.localWorkspace, undefined)
})

test('consultation images use their own scoped IPC and validate byte imports before crossing preload', async () => {
  const { api, invocations } = loadPreload('file:', '#/consult')
  const images = api.consultation.attachments
  assert.equal(Object.isFrozen(images), true)
  await images.importAttachment('session', { name: 'paste.png', mimeType: 'image/png', bytes: Uint8Array.from([1, 2, 3]) })
  assert.equal(invocations[0].channel, 'consultation:attachment-import')
  assert.equal(invocations[0].args[0].groupId, 'session')
  assert.throws(() => images.importAttachment('session', { name: 'bad.png', mimeType: 'image/png', bytes: [] }), /BYTES_INVALID/)
  await images.preview('image-id'); await images.source('image-id'); await images.discard(['image-id']); await images.pickAttachments('session')
  assert.deepEqual(invocations.slice(1).map(value => value.channel), [
    'consultation:attachment-preview', 'consultation:image-source', 'consultation:attachment-discard', 'consultation:attachment-pick'])
  assert.equal(api.localAttachments, undefined)
})

test('local preload exposes the local-only Veil API', async () => {
  const { api, exposedName, invocations } = loadPreload('file:')

  assert.equal(exposedName, 'veilDesktop')
  assert.equal(Object.isFrozen(api), true)
  assert.equal(api.localOnly, true)
  assert.equal(api.platform, process.platform)
  assert.equal(Object.isFrozen(api.localAgentConnector), true)
  assert.equal(Object.isFrozen(api.localSkillTrust), true)
  assert.equal(Object.isFrozen(api.sshTerminal), true)
  assert.equal(Object.isFrozen(api.localOutcome), true)
  assert.deepEqual(Object.keys(api.localOutcome), ['recordAdoption'])
  assert.equal('cloudAgent' in api, false)
  assert.equal('cloudAgentBridge' in api, false)
  assert.deepEqual(Object.keys(api.sshTerminal).sort(), [
    'acknowledge', 'close', 'create', 'input', 'list', 'onEvent', 'resize', 'start',
  ])
  assert.deepEqual(
    Object.keys(api.localWorkspace).sort(),
    [
      'cancelFollowup', 'enqueue', 'controlAgent', 'createGroup', 'decideHumanGate', 'defaultDirectory', 'deleteGroup', 'deleteMessage', 'get', 'onChanged',
      'onOpenGroup', 'onRunEvent', 'onRunFinished', 'pickDirectory', 'refreshAgents', 'send',
      'steer', 'stop', 'updateGroup', 'listHandoffs', 'saveHandoff', 'searchHistory', 'getHistorySettings', 'saveHistorySettings', 'conversationFolders',
    ].sort(),
  )
  assert.equal('configure' in api.localWorkspace, false)
  assert.equal('cancelConfigure' in api.localWorkspace, false)
  assert.equal('localAgentProvider' in api, false)
  await api.localWorkspace.deleteMessage('group-1', 'message-1')
  assert.deepEqual(invocations, [{
    channel: 'local-workspace:delete-message',
    args: ['group-1', 'message-1'],
  }])
  invocations.length = 0

  assert.deepEqual(
    Object.keys(api.localAgentConnector).sort(),
    [
      'approve', 'audit', 'configure', 'delete', 'disable', 'import', 'inspect',
      'install', 'list', 'packages', 'remove', 'revoke', 'test', 'upgrade',
    ].sort(),
  )
  const packageId = `connector-package-${'b'.repeat(64)}`
  const configuration = {
    manifestId: `connector-manifest-${'a'.repeat(64)}`,
    label: 'Review account',
    credentials: { account: 'renderer-entered-secret' },
  }
  await api.localAgentConnector.list()
  await api.localAgentConnector.packages()
  await api.localAgentConnector.import()
  await api.localAgentConnector.inspect(packageId)
  await api.localAgentConnector.audit(packageId)
  await api.localAgentConnector.approve(packageId)
  await api.localAgentConnector.install(packageId)
  await api.localAgentConnector.configure(configuration)
  await api.localAgentConnector.test('custom-0123456789abcdef')
  await api.localAgentConnector.disable(packageId)
  await api.localAgentConnector.revoke(packageId)
  await api.localAgentConnector.upgrade(packageId)
  await api.localAgentConnector.remove(packageId)
  await api.localAgentConnector.delete('custom-0123456789abcdef')
  assert.deepEqual(invocations, [
    { channel: 'local-agent-connector:list', args: [] },
    { channel: 'local-agent-connector:packages', args: [] },
    { channel: 'local-agent-connector:import', args: [] },
    { channel: 'local-agent-connector:inspect', args: [packageId] },
    { channel: 'local-agent-connector:audit', args: [packageId] },
    { channel: 'local-agent-connector:approve', args: [packageId] },
    { channel: 'local-agent-connector:install', args: [packageId] },
    { channel: 'local-agent-connector:configure', args: [configuration] },
    { channel: 'local-agent-connector:test', args: ['custom-0123456789abcdef'] },
    { channel: 'local-agent-connector:disable', args: [packageId] },
    { channel: 'local-agent-connector:revoke', args: [packageId] },
    { channel: 'local-agent-connector:upgrade', args: [packageId] },
    { channel: 'local-agent-connector:remove', args: [packageId] },
    {
      channel: 'local-agent-connector:delete',
      args: ['custom-0123456789abcdef'],
    },
  ])
})

test('local preload exposes the complete narrow Knowledge Connector lifecycle', async () => {
  const { api, invocations } = loadPreload('file:')

  assert.equal(Object.isFrozen(api.localKnowledgeBase), true)
  assert.deepEqual(
    Object.keys(api.localKnowledgeBase).sort(),
    ['openGuide', 'pickObsidianVault', 'status'],
  )
  assert.equal('readVault' in api.localKnowledgeBase, false)
  assert.equal('runCommand' in api.localKnowledgeBase, false)
  assert.equal(Object.isFrozen(api.localKnowledgeConnector), true)
  assert.deepEqual(
    Object.keys(api.localKnowledgeConnector).sort(),
    [
      'authorize', 'citation', 'fetch', 'list', 'probe', 'revoke',
      'search', 'select', 'snapshot',
    ],
  )

  await api.localKnowledgeBase.status()
  await api.localKnowledgeBase.openGuide('feishu', 'login')
  await api.localKnowledgeBase.pickObsidianVault()
  await api.localKnowledgeConnector.authorize('knowledge.filesystem')
  await api.localKnowledgeConnector.list()
  await api.localKnowledgeConnector.probe('obsidian-vault-1')
  const sourceRequest = {
    sourceId: `knowledge-source-${'a'.repeat(64)}`,
    locator: 'notes/decision.md',
  }
  await api.localKnowledgeConnector.search('obsidian-vault-1', { query: 'decision', limit: 5 })
  await api.localKnowledgeConnector.fetch('obsidian-vault-1', sourceRequest)
  await api.localKnowledgeConnector.snapshot('obsidian-vault-1', sourceRequest)
  await api.localKnowledgeConnector.citation('obsidian-vault-1', {
    snapshotId: `knowledge-snapshot-${'b'.repeat(64)}`,
  })
  await api.localKnowledgeConnector.select('obsidian-vault-1', {
    ...sourceRequest,
    captureMode: 'snapshot',
  })
  await api.localKnowledgeConnector.revoke('obsidian-vault-1')

  assert.deepEqual(invocations, [
    { channel: 'local-knowledge-base:status', args: [] },
    { channel: 'local-knowledge-base:open-guide', args: ['feishu', 'login'] },
    { channel: 'local-knowledge-base:pick-obsidian-vault', args: [] },
    { channel: 'local-knowledge-connector:authorize', args: ['knowledge.filesystem'] },
    { channel: 'local-knowledge-connector:list', args: [] },
    { channel: 'local-knowledge-connector:probe', args: ['obsidian-vault-1'] },
    {
      channel: 'local-knowledge-connector:search',
      args: ['obsidian-vault-1', { query: 'decision', limit: 5 }],
    },
    {
      channel: 'local-knowledge-connector:fetch',
      args: ['obsidian-vault-1', sourceRequest],
    },
    {
      channel: 'local-knowledge-connector:snapshot',
      args: ['obsidian-vault-1', sourceRequest],
    },
    {
      channel: 'local-knowledge-connector:citation',
      args: ['obsidian-vault-1', {
        snapshotId: `knowledge-snapshot-${'b'.repeat(64)}`,
      }],
    },
    {
      channel: 'local-knowledge-connector:select',
      args: ['obsidian-vault-1', {
        sourceId: `knowledge-source-${'a'.repeat(64)}`,
        locator: 'notes/decision.md',
        captureMode: 'snapshot',
      }],
    },
    { channel: 'local-knowledge-connector:revoke', args: ['obsidian-vault-1'] },
  ])
})

test('local preload exposes cancellable read-only run lifecycle subscriptions', () => {
  const { api, invocations, listeners } = loadPreload('file:')
  const finished = []
  const events = []
  const opened = []
  const cancelFinished = api.localWorkspace.onRunFinished(result => finished.push(result))
  const cancelEvent = api.localWorkspace.onRunEvent(event => events.push(event))
  const cancelOpened = api.localWorkspace.onOpenGroup(request => opened.push(request))

  listeners.get('local-workspace:run-finished')({}, {
    groupId: 'group-1', status: 'completed',
  })
  listeners.get('local-workspace:run-event')({}, {
    runId: 'run-1', agentRunId: 'agent-1', type: 'status', status: 'running',
  })
  listeners.get('local-workspace:open-group')({}, { groupId: 'group-1' })
  assert.deepEqual(finished, [{ groupId: 'group-1', status: 'completed' }])
  assert.deepEqual(events, [{
    runId: 'run-1', agentRunId: 'agent-1', type: 'status', status: 'running',
  }])
  assert.deepEqual(opened, [{ groupId: 'group-1' }])
  assert.deepEqual(invocations, [])

  cancelFinished()
  cancelEvent()
  cancelOpened()
  assert.equal(listeners.has('local-workspace:run-finished'), false)
  assert.equal(listeners.has('local-workspace:run-event'), false)
  assert.equal(listeners.has('local-workspace:open-group'), false)
})

test('local preload binds stop requests to the visible run identifier', async () => {
  const { api, invocations } = loadPreload('file:')

  await api.localWorkspace.stop('group-1', 'run-1')

  assert.deepEqual(invocations, [
    { channel: 'local-workspace:stop', args: ['group-1', 'run-1'] },
  ])
})

test('local preload exposes one narrow Adoption recording method', async () => {
  const { api, invocations } = loadPreload('file:')
  const request = {
    artifactId: `artifact-${'a'.repeat(64)}`,
    status: 'exported',
    evidenceIds: [],
    findingIds: [],
    destinationRef: { kind: 'workspace-relative', path: 'exports/report.md' },
    previousAdoptionId: null,
  }

  await api.localOutcome.recordAdoption(request)

  assert.deepEqual(invocations, [{
    channel: 'local-outcome:record-adoption',
    args: [request],
  }])
})

test('local preload exposes narrow Human Gate and per-Agent control requests', async () => {
  const { api, invocations } = loadPreload('file:')
  const gateId = `human-gate-${'a'.repeat(64)}`

  await api.localWorkspace.controlAgent('group-1', 'run-1', 'hermes', 'retry')
  await api.localWorkspace.controlAgent('group-1', 'run-1', 'hermes', 'replace', 'codex')
  await api.localWorkspace.decideHumanGate(gateId, {
    status: 'approved', optionId: 'allow-once',
  })

  assert.deepEqual(invocations, [
    {
      channel: 'local-workspace:control-agent',
      args: ['group-1', 'run-1', 'hermes', 'retry', ''],
    },
    {
      channel: 'local-workspace:control-agent',
      args: ['group-1', 'run-1', 'hermes', 'replace', 'codex'],
    },
    {
      channel: 'local-workspace:decide-human-gate',
      args: [gateId, { status: 'approved', optionId: 'allow-once' }],
    },
  ])
})

test('local preload exposes only the narrow Agent installer methods', async () => {
  const { api, invocations } = loadPreload('file:')

  assert.equal(Object.isFrozen(api.agentInstaller), true)
  assert.deepEqual(
    Object.keys(api.agentInstaller).sort(),
    ['cancel', 'catalog', 'onChanged', 'setSidebarVisibility', 'skills', 'start', 'state'],
  )
  await api.agentInstaller.skills('codex')
  await api.agentInstaller.setSidebarVisibility('hermes', true)
  assert.deepEqual(invocations, [
    { channel: 'local-agent-installer:skills', args: ['codex'] },
    { channel: 'local-agent-installer:set-sidebar-visibility', args: ['hermes', true] },
  ])
})

test('WorkBuddy preload exposes only native model listing and ID selection', async () => {
  const { api, invocations } = loadPreload('file:')
  assert.equal(Object.isFrozen(api.workBuddy), true)
  assert.deepEqual(Object.keys(api.workBuddy).sort(), ['setModel', 'settings'])
  await api.workBuddy.settings()
  await api.workBuddy.setModel('text')
  assert.deepEqual(invocations, [
    { channel: 'local-workbuddy:settings', args: [] },
    { channel: 'local-workbuddy:set-model', args: ['text'] },
  ])
})

test('work preferences preload exposes only local get and save', async () => {
  const { api, invocations } = loadPreload('file:')
  assert.equal(Object.isFrozen(api.workPreferences), true)
  assert.deepEqual(Object.keys(api.workPreferences).sort(), ['get', 'save'])
  await api.workPreferences.get()
  await api.workPreferences.save({ detail: 'concise' })
  assert.deepEqual(invocations, [
    { channel: 'local-work-preferences:get', args: [] },
    { channel: 'local-work-preferences:save', args: [{ detail: 'concise' }] },
  ])
})

test('local preload exposes only review and revocation for Skill trust', async () => {
  const { api, invocations } = loadPreload('file:')
  const bindingId = `skill-trust-binding-${'a'.repeat(64)}`

  assert.equal(Object.isFrozen(api.localSkillTrust), true)
  assert.deepEqual(Object.keys(api.localSkillTrust).sort(), ['list', 'revoke'])
  await api.localSkillTrust.list()
  await api.localSkillTrust.revoke(bindingId)
  assert.deepEqual(invocations, [
    { channel: 'local-skill-trust:list', args: [] },
    { channel: 'local-skill-trust:revoke', args: [bindingId] },
  ])
})

test('local preload exposes only create and delete for Custom Agents', async () => {
  const { api, invocations } = loadPreload('file:')

  assert.equal(Object.isFrozen(api.customAgent), true)
  assert.deepEqual(Object.keys(api.customAgent).sort(), ['create', 'delete'])
  assert.equal('list' in api.customAgent, false)
  assert.equal('run' in api.customAgent, false)
  assert.equal('pickExecutable' in api.customAgent, false)

  await api.customAgent.create({
    label: 'Review Agent',
    description: 'Reviews changes.',
    args: ['review'],
    promptMode: 'stdin',
  })
  await api.customAgent.delete('custom-0123456789abcdef')

  assert.deepEqual(invocations, [
    {
      channel: 'local-custom-agent:create',
      args: [{
        label: 'Review Agent',
        description: 'Reviews changes.',
        args: ['review'],
        promptMode: 'stdin',
      }],
    },
    {
      channel: 'local-custom-agent:delete',
      args: ['custom-0123456789abcdef'],
    },
  ])
})

test('local preload exposes attachment import and open without filesystem read or path resolution', async () => {
  const { api, invocations } = loadPreload('file:')

  assert.equal(Object.isFrozen(api.localAttachments), true)
  assert.deepEqual(
    Object.keys(api.localAttachments).sort(),
    ['discard', 'importAttachment', 'inspect', 'open', 'pickAttachments', 'preview'],
  )
  assert.equal('read' in api.localAttachments, false)
  assert.equal('resolve' in api.localAttachments, false)
  const bytes = Uint8Array.from([1, 2, 3])
  await api.localAttachments.pickAttachments(2)
  await api.localAttachments.importAttachment({
    name: 'diagram.png', mimeType: 'image/png', bytes,
  })
  bytes[0] = 9
  const documentBytes = Uint8Array.from(Buffer.from('%PDF-1.7'))
  await api.localAttachments.importAttachment({
    name: 'brief.pdf', mimeType: 'application/pdf', bytes: documentBytes,
  })
  documentBytes[0] = 0
  const archiveBytes = Uint8Array.from(Buffer.from('PK\u0003\u0004archive'))
  await api.localAttachments.importAttachment({
    name: 'source.zip', mimeType: 'application/zip', bytes: archiveBytes,
  })
  archiveBytes[0] = 0
  await api.localAttachments.preview('attachment-1')
  await api.localAttachments.open('attachment-1')
  await api.localAttachments.discard(['attachment-1'])
  assert.deepEqual(invocations, [
    { channel: 'local-attachments:pick', args: [2] },
    {
      channel: 'local-attachments:import',
      args: [{ name: 'diagram.png', mimeType: 'image/png', bytes: Uint8Array.from([1, 2, 3]) }],
    },
    {
      channel: 'local-attachments:import',
      args: [{
        name: 'brief.pdf',
        mimeType: 'application/pdf',
        bytes: Uint8Array.from(Buffer.from('%PDF-1.7')),
      }],
    },
    {
      channel: 'local-attachments:import',
      args: [{
        name: 'source.zip',
        mimeType: 'application/zip',
        bytes: Uint8Array.from(Buffer.from('PK\u0003\u0004archive')),
      }],
    },
    { channel: 'local-attachments:preview', args: ['attachment-1'] },
    { channel: 'local-attachments:open', args: ['attachment-1'] },
    { channel: 'local-attachments:discard', args: [['attachment-1']] },
  ])
})

test('local preload rejects unbounded or unsupported renderer attachment payloads before IPC', async () => {
  const { api, invocations } = loadPreload('file:')

  assert.throws(
    () => api.localAttachments.importAttachment({
      name: 'array.png', mimeType: 'image/png', bytes: [1, 2, 3],
    }),
    { code: 'LOCAL_ATTACHMENT_BYTES_INVALID' },
  )
  await api.localAttachments.importAttachment({
    name: 'animation.gif', mimeType: 'image/gif', bytes: Uint8Array.from([1]),
  })
  await api.localAttachments.importAttachment({
    name: 'preview.webp', mimeType: 'image/webp', bytes: Uint8Array.from([1]),
  })
  assert.throws(
    () => api.localAttachments.importAttachment({
      name: 'large.png', mimeType: 'image/png', bytes: new Uint8Array((8 * 1024 * 1024) + 1),
    }),
    { code: 'LOCAL_ATTACHMENT_TOO_LARGE' },
  )
  assert.deepEqual(invocations, [
    {
      channel: 'local-attachments:import',
      args: [{ name: 'animation.gif', mimeType: 'image/gif', bytes: Uint8Array.from([1]) }],
    },
    {
      channel: 'local-attachments:import',
      args: [{ name: 'preview.webp', mimeType: 'image/webp', bytes: Uint8Array.from([1]) }],
    },
  ])
})

test('remote preload does not expose local credentials, workspace, or installer APIs', () => {
  const { api, exposedName } = loadPreload('https:')

  assert.equal(exposedName, 'veilDesktop')
  assert.equal(api.isDesktop, true)
  assert.equal(api.localOnly, true)
  assert.equal('clipboard' in api, false)
  assert.equal('getAuthToken' in api, false)
  assert.equal('localWorkspace' in api, false)
  assert.equal('workBuddy' in api, false)
  assert.equal('workPreferences' in api, false)
  assert.equal('cloudAgent' in api, false)
  assert.equal('localOutcome' in api, false)
  assert.equal('agentInstaller' in api, false)
  assert.equal('localSkillTrust' in api, false)
  assert.equal('customAgent' in api, false)
  assert.equal('localAttachments' in api, false)
  assert.equal('localAgentProvider' in api, false)
  assert.equal('localKnowledgeBase' in api, false)
  assert.equal('harnessSessions' in api, false)
})

test('SSH terminal preload exposes its scoped session methods to the main workbench', async () => {
  const { api, invocations, listeners } = loadPreload('file:')
  assert.deepEqual(Object.keys(api.sshTerminal).sort(), [
    'acknowledge', 'close', 'create', 'input', 'list', 'onEvent', 'resize', 'start',
  ])
  const seen = []
  const unsubscribe = api.sshTerminal.onEvent(value => seen.push(value))
  listeners.get('ssh-terminal:event')({}, { type: 'data', id: 'session-1', seq: 1, data: 'ok' })
  await api.sshTerminal.list()
  await api.sshTerminal.create('server-1')
  await api.sshTerminal.start('session-1', 80, 24)
  await api.sshTerminal.input('session-1', 'pwd\r')
  await api.sshTerminal.resize('session-1', 100, 30)
  await api.sshTerminal.acknowledge('session-1', 1)
  await api.sshTerminal.close('session-1')
  unsubscribe()
  assert.deepEqual(seen, [{ type: 'data', id: 'session-1', seq: 1, data: 'ok' }])
  assert.equal(listeners.has('ssh-terminal:event'), false)
  assert.deepEqual(invocations.map(row => row.channel), [
    'ssh-terminal:list', 'ssh-terminal:create', 'ssh-terminal:start', 'ssh-terminal:input',
    'ssh-terminal:resize', 'ssh-terminal:acknowledge', 'ssh-terminal:close',
  ])
  assert.equal(loadPreload('file:', '#/consult').api.sshTerminal, undefined)
})

test('native suspension has no caller-supplied capture target and is absent from consultation preload', async () => {
  const { api, invocations } = loadPreload('file:')
  await api.harnessSessions.suspendNative({ path: 'ignored', rect: { x: 0, y: 0, width: 99999, height: 99999 } })
  assert.deepEqual(invocations, [{ channel: 'harness-native:suspend', args: [] }])
  assert.equal(loadPreload('file:', '#/consult').api.harnessSessions, undefined)
})
