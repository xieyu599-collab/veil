const http = require('node:http')
const fs = require('node:fs')
const { randomBytes, randomInt, randomUUID, createHash, timingSafeEqual } = require('node:crypto')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')
const { MobileTools, metadata } = require('./mobile-tools.cjs')
const { MobileFollowups } = require('./mobile-followups.cjs')
const { normalizeRawEvent } = require('../runs/run-harness-normalization.cjs')

// Same bounded, secret/path-redacted public event contract as desktop progress.
// Never spread raw provider traces, config, credentials or reasoning bodies.
function publicRunEvent(input) {
  const event = normalizeRawEvent(input)
  if (!event) return null
  return { ...Object.fromEntries(['runId', 'agentRunId', 'agentKind', 'groupId', 'seq', 'firstSeq']
    .filter(key => input[key] !== undefined).map(key => [key, input[key]])), ...event }
}

const hash = value => createHash('sha256').update(value).digest('hex')
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value)
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }) }
const fields = (value, names) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => names.includes(key))
const equal = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }
const publicReceipt = record => ({ ...Object.fromEntries(['requestId', 'groupId', 'state', 'runId', 'messageId', 'error', 'createdAt'].map(key => [key, record[key] || ''])),
  targetKinds: [...(record.targetKinds || [])], executionMode: record.executionMode || 'manual',
  ...(record.deliveryMode ? { deliveryMode: record.deliveryMode } : {}) })
const terminal = new Set(['completed', 'partial', 'failed', 'stopped', 'timeout', 'interrupted', 'budget-exhausted', 'circuit-breaker', 'round-limit'])
const DEVICE_ONLINE_TTL = 45000
const groupDTO = group => ({ id: group.id, name: group.name,
  conversationType: group.conversationType === 'direct' ? 'direct' : 'group',
  agentKind: group.directAgentKind || '', agentKinds: [...(group.agentKinds || [])] })

// Optional local gateway. The Electron main process remains the only executor.
// Credentials are returned once at pairing; only one-way hashes are persisted.
class VeilMobileService {
  constructor({ storagePath, getWorkspace, linkedBusy = async () => false, hydrateConversation = async () => {}, nativeStatus = () => null,
    enqueueNative = null, nativeDelivery = null, port = 18789, now = Date.now, ...tools }) {
    Object.assign(this, { storagePath, getWorkspace, linkedBusy, hydrateConversation, nativeStatus, enqueueNative, nativeDelivery, port, now })
    this.data = { version: 1, enabled: false, accessMode: 'all', groupIds: [], devices: [], requests: [] }
    if (fs.existsSync(storagePath)) {
      const saved = JSON.parse(fs.readFileSync(storagePath, 'utf8'))
      if (saved.version !== 1 || !Array.isArray(saved.devices) || !Array.isArray(saved.requests)
        || !Array.isArray(saved.groupIds)
        || (saved.accessMode !== undefined && !['all', 'selected'].includes(saved.accessMode))
        || saved.devices.some(device => !Array.isArray(device.groupIds)
          || (device.accessMode !== undefined && !['all', 'selected'].includes(device.accessMode)))) throw new Error('VEIL_REMOTE_STORAGE_INVALID')
      // Old installations and devices keep their explicit scope until a new
      // desktop pairing action opts into access to current and future chats.
      saved.accessMode ||= 'selected'
      this.data = saved
    }
    // Never re-dispatch a request whose outcome is uncertain after a restart.
    for (const request of this.data.requests) if (!terminal.has(request.state) && !request.nativeQueued) request.state = 'interrupted'
    this.epoch = randomUUID(); this.seq = 0; this.events = []; this.eventBytes = 0
    this.clients = new Set(); this.presencePersistTimer = null; this.lastPresencePersist = 0
    this.pairing = null; this.pairMisses = 0; this.pairBlockedUntil = 0
    this.locks = new Set(); this.jobs = new Set(); this.server = null; this.unsubscribe = null
    this.tools = new MobileTools(this, tools)
    this.followups = new MobileFollowups(this)
  }
  receipt(record) { return publicReceipt(record) }
  save() { atomicWritePrivateFile(this.storagePath, JSON.stringify(this.data)) }
  workspace() { const ws = this.getWorkspace(); if (!ws) fail(503, 'workspace-unavailable'); return ws }
  desktopStatus() {
    return { enabled: Boolean(this.server?.listening), port: this.port,
      accessMode: this.data.accessMode,
      groupIds: [...this.data.groupIds],
      devices: this.data.devices.map(({ id, name, createdAt, accessMode, lastSeenAt = 0 }) => ({
        id, name, createdAt, accessMode: accessMode || 'selected', lastSeenAt,
        online: Boolean(this.server?.listening && lastSeenAt && this.now() - lastSeenAt <= DEVICE_ONLINE_TTL),
      })),
      pairingExpiresAt: this.pairing?.expiresAt || 0 }
  }
  async configure(input) {
    if (!fields(input, ['enabled', 'groupIds', 'accessMode']) || typeof input.enabled !== 'boolean') fail(400, 'invalid-settings')
    const accessMode = input.accessMode === undefined ? 'selected' : input.accessMode
    const groupIds = input.groupIds === undefined && accessMode === 'all' ? [] : input.groupIds
    if (!['all', 'selected'].includes(accessMode) || !Array.isArray(groupIds)
      || groupIds.length > 200 || !groupIds.every(id) || (accessMode === 'all' && groupIds.length)) fail(400, 'invalid-settings')
    const allowed = new Set(this.workspace().snapshot().groups.map(g => g.id))
    if (groupIds.some(value => !allowed.has(value))) fail(400, 'invalid-conversation')
    const before = structuredClone(this.data)
    this.data.enabled = input.enabled; this.data.accessMode = accessMode; this.data.groupIds = [...new Set(groupIds)]
    try { this.save(); if (input.enabled) await this.start(); else await this.close() }
    catch (error) { this.data = before; this.save(); throw error }
    if (before.accessMode !== accessMode || JSON.stringify(before.groupIds) !== JSON.stringify(this.data.groupIds)) this.pairing = null
    this.invalidateClients()
    return this.desktopStatus()
  }
  beginPairing() {
    if (!this.server?.listening || (this.data.accessMode !== 'all' && !this.data.groupIds.length)) fail(409, 'remote-disabled')
    if (this.now() < this.pairBlockedUntil) fail(429, 'pairing-rate-limited')
    const code = String(randomInt(0, 100000000)).padStart(8, '0')
    this.pairing = { codeHash: hash(code), expiresAt: this.now() + 120000 }
    return { code, expiresAt: this.pairing.expiresAt }
  }
  pair(input) {
    if (!this.server?.listening || !this.data.enabled) fail(409, 'remote-disabled')
    if (this.now() < this.pairBlockedUntil) fail(429, 'pairing-rate-limited')
    if (!fields(input, ['code', 'name']) || typeof input.code !== 'string' || !/^\d{8}$/.test(input.code)
      || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 60) fail(400, 'invalid-pairing')
    if (!this.pairing || this.pairing.expiresAt < this.now() || !equal(hash(input.code), this.pairing.codeHash)) {
      if (++this.pairMisses >= 8) { this.pairBlockedUntil = this.now() + 300000; this.pairing = null; this.pairMisses = 0 }
      fail(401, 'pairing-rejected')
    }
    if (this.data.devices.length >= 20) fail(409, 'device-limit')
    const token = randomBytes(32).toString('base64url')
    const device = { id: randomUUID(), tokenHash: hash(token), name: input.name.trim(),
      accessMode: this.data.accessMode,
      groupIds: [...this.data.groupIds], createdAt: this.now(), lastSeenAt: this.now() }
    this.data.devices.push(device)
    try { this.save() } catch (error) { this.data.devices.pop(); throw error }
    this.pairing = null; this.pairMisses = 0
    return { token, deviceId: device.id }
  }
  touchDevice(device) {
    device.lastSeenAt = this.now()
    if (this.presencePersistTimer) return
    this.presencePersistTimer = setTimeout(() => {
      this.presencePersistTimer = null
      try { this.save(); this.lastPresencePersist = this.now() } catch { /* presence is best-effort */ }
    }, Math.max(1000, 60000 - (this.now() - this.lastPresencePersist)))
    this.presencePersistTimer.unref?.()
  }
  revoke(deviceId) {
    if (!id(deviceId)) fail(400, 'invalid-device')
    const before = this.data.devices
    this.data.devices = before.filter(device => device.id !== deviceId)
    try { this.save() } catch (error) { this.data.devices = before; throw error }
    this.invalidateClients(); return this.desktopStatus()
  }
  authorize(token) {
    if (!this.data.enabled || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'device-required')
    const digest = hash(token), device = this.data.devices.find(d => equal(d.tokenHash, digest))
    if (!device) fail(401, 'device-required')
    return device
  }
  scope(device, groupId) {
    if (!id(groupId) || !this.allows(groupId) || (device.accessMode !== 'all' && !device.groupIds.includes(groupId))) fail(403, 'conversation-denied')
    const group = this.workspace().state.groups.find(g => g.id === groupId)
    if (!group) fail(404, 'conversation-unavailable')
    return group
  }
  allows(groupId) { return this.data.accessMode === 'all' || this.data.groupIds.includes(groupId) }
  groupOptions(device) {
    const ws = this.workspace()
    const canCreate = this.data.accessMode === 'all' && device.accessMode === 'all'
    const allowed = new Set(this.list(device).items.map(group => group.id))
    return { canCreate, reason: canCreate ? '' : 'full-access-required',
      agents: (ws.detectedAgents || []).map(agent => ({ kind: agent.kind,
        name: String(agent.name || agent.kind), available: agent.available === true })),
      contexts: [...new Map(ws.state.groups.filter(group => allowed.has(group.id)).map(group => [group.workdir, group])).values()]
        .map(group => ({ id: group.id, name: group.name || 'Veil' })),
      defaultReadOnly: true }
  }
  createGroup(device, input) {
    device = this.authorizeById(device.id)
    if (this.data.accessMode !== 'all' || device.accessMode !== 'all') fail(403, 'full-access-required')
    if (!fields(input, ['requestId', 'agentKinds', 'name', 'contextGroupId']) || !id(input.requestId)
      || !Array.isArray(input.agentKinds) || !input.agentKinds.length || input.agentKinds.length > 20
      || !input.agentKinds.every(kind => typeof kind === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(kind))
      || new Set(input.agentKinds).size !== input.agentKinds.length
      || (input.name !== undefined && (typeof input.name !== 'string' || input.name.length > 60 || /[\0\r\n]/.test(input.name)))
      || (input.contextGroupId !== undefined && !id(input.contextGroupId))) fail(400, 'invalid-group')
    const ws = this.workspace(), key = hash(JSON.stringify([device.id, input.requestId]))
    const fingerprint = hash(JSON.stringify([input.agentKinds, input.name || '', input.contextGroupId || '']))
    // Marker and group share one atomic workspace commit, including crash recovery.
    const existing = ws.state.groups.find(group => group.mobileCreation?.key === key)
    if (existing) {
      this.scope(device, existing.id)
      if (existing.mobileCreation.fingerprint !== fingerprint) fail(409, 'request-conflict')
      return { group: groupDTO(existing), created: false }
    }
    const available = new Set((ws.detectedAgents || []).filter(agent => agent.available).map(agent => agent.kind))
    if (input.agentKinds.some(kind => !available.has(kind))) fail(409, 'agent-unavailable')
    if (ws.state.groups.length >= 2000) fail(409, 'group-limit')
    const context = input.contextGroupId ? this.scope(device, input.contextGroupId) : null
    const group = ws.createGroup({ name: input.name?.trim() || input.agentKinds.map(kind => ws.agentLabel(kind)).join(' · ').slice(0, 60),
      conversationType: 'group', agentKinds: [...input.agentKinds],
      ...(context ? { workdir: context.workdir } : {}), allowWrite: false,
      mobileCreation: { key, fingerprint } })
    return { group: groupDTO(group), created: true }
  }
  list(device) {
    const snapshot = this.workspace().snapshot()
    return { items: snapshot.groups.filter(g => this.allows(g.id) && (device.accessMode === 'all' || device.groupIds.includes(g.id)))
      .map(g => ({ ...groupDTO(g), allowWrite: g.allowWrite === true,
        ...(g.directAgentKind === 'deepseek-harness' && id(g.harnessSessionId) ? { harnessSessionId: g.harnessSessionId } : {}),
        updatedAt: g.updatedAt, running: snapshot.runningGroupIds.includes(g.id) || this.nativeStatus(g.id)?.running === true })), epoch: this.epoch, cursor: this.seq,
      agents: (this.workspace().detectedAgents || []).filter(a => a.kind !== 'opencodereview' && a.showInSidebar !== false && !a.cloud
        && (a.available === true || a.installed === true || snapshot.groups.some(g => g.conversationType === 'direct' && g.directAgentKind === a.kind)))
        .map(a => ({ kind: a.kind, name: String(a.label || a.name || a.kind), available: a.available === true, installed: a.installed === true })) }
  }
  snapshot(device, groupId) {
    const group = this.scope(device, groupId), snapshot = this.workspace().snapshot()
    const messages = snapshot.messages.filter(m => m.groupId === groupId).slice(-300)
    // Completed runs leave the live workspace snapshot. Recover their PUBLIC
    // steps from durable message capsules, with a response-wide payload bound.
    const messageEvents = new Map()
    let eventBudget = 512
    for (let index = messages.length - 1; index >= 0 && eventBudget > 0; index--) {
      const message = messages[index]
      const steps = (message.trace?.steps || message.trace?.events || []).slice(-Math.min(200, eventBudget))
      const events = steps.map((event, order) => publicRunEvent({ ...event,
        id: event.id || event.evidenceId, seq: event.seq || order + 1 })).filter(Boolean)
      messageEvents.set(message.id, events); eventBudget -= events.length
    }
    // Explicit DTOs, never spread local groups, Agent configuration or raw traces.
    return { epoch: this.epoch, cursor: this.seq, group: groupDTO(group),
      running: snapshot.runningGroupIds.includes(groupId) || this.nativeStatus(groupId)?.running === true, interaction: this.followups.interaction(group),
      pendingMessages: this.followups.snapshot(device, groupId),
      messages: messages.map(m => ({ id: m.id, role: m.role,
        content: String(m.content || ''), agentKind: m.agentKind || '', createdAt: m.createdAt,
        threadRootId: m.threadRootId || '', targetKinds: m.targetKinds || [],
        attachments: (m.attachments || []).map(metadata),
        runId: m.trace?.runId || '', agentRunId: m.trace?.agentRunId || '', events: messageEvents.get(m.id) || [] })),
      runs: snapshot.runs.filter(r => r.groupId === groupId).map(r => ({ runId: r.runId, taskId: r.taskId || '', status: r.status,
        targetKinds: r.targetKinds || [],
        agents: (r.agentRuns || []).map(a => ({ agentRunId: a.agentRunId, kind: a.kind, status: a.status, output: a.output || '', seq: a.eventCursor || 0,
          events: (a.events || []).filter(event => event.type !== 'answer_delta').slice(-512).map(publicRunEvent).filter(Boolean) })) })),
      receipts: this.data.requests.filter(r => r.deviceId === device.id && r.groupId === groupId).slice(-100).map(publicReceipt) }
  }
  publish(type, groupId, payload = {}) {
    const event = { epoch: this.epoch, seq: ++this.seq, type, groupId, ...payload }
    const size = Buffer.byteLength(JSON.stringify(event))
    if (size > 512 * 1024) return this.publish('changed', groupId)
    this.events.push({ event, size }); this.eventBytes += size
    while (this.events.length > 512 || this.eventBytes > 2 * 1024 * 1024) this.eventBytes -= this.events.shift().size
    for (const client of this.clients) if (client.groupId === groupId) this.writeEvent(client, event)
  }
  writeEvent(client, event) {
    try {
      const device = this.authorize(client.token); this.scope(device, client.groupId)
      if (client.res.writableLength > 512 * 1024) { client.res.destroy(); return }
      client.res.write('data: ' + JSON.stringify(event) + '\n\n')
    } catch { client.res.end() }
  }
  invalidateClients() { for (const client of this.clients) this.writeEvent(client, { type: 'resync', epoch: this.epoch, cursor: this.seq }) }
  request(device, requestId) {
    if (!id(requestId)) fail(400, 'invalid-request')
    const record = this.data.requests.find(r => r.deviceId === device.id && r.requestId === requestId)
    if (!record) fail(404, 'request-unavailable')
    this.scope(device, record.groupId); return publicReceipt(record)
  }
  async send(device, input) {
    if (!fields(input, ['requestId', 'groupId', 'text', 'targetKinds', 'executionMode', 'attachments', 'mode']) || !id(input.requestId) || typeof input.text !== 'string'
      || (input.mode !== undefined && !['steer', 'queue'].includes(input.mode))
      || (!input.text.trim() && !input.attachments?.length) || input.text.length > 16000 || input.text.includes('\0')) fail(400, 'invalid-message')
    const group = this.scope(device, input.groupId)
    const direct = group.conversationType === 'direct'
    const targets = input.targetKinds === undefined && direct ? [group.directAgentKind] : input.targetKinds
    const mode = input.executionMode === undefined ? 'manual' : input.executionMode
    if (!Array.isArray(targets) || !targets.length || targets.length > 20 || !targets.every(kind => typeof kind === 'string' && group.agentKinds.includes(kind))
      || new Set(targets).size !== targets.length || !['manual', 'auto'].includes(mode)
      || (direct && (mode !== 'manual' || targets.length !== 1 || targets[0] !== group.directAgentKind))) fail(400, 'invalid-recipients')
    // Preserve old direct-chat retry fingerprints; group commands include every
    // execution choice so a retry can never silently change recipients or mode.
    const parts = direct ? [group.id, input.text] : [group.id, input.text, targets, mode]
    if (input.attachments?.length) parts.push(input.attachments)
    if (input.mode !== undefined) parts.push({ mode: input.mode })
    const fingerprint = hash(JSON.stringify(parts))
    const existing = this.data.requests.find(r => r.deviceId === device.id && r.requestId === input.requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint) fail(409, 'request-conflict')
      return publicReceipt(existing)
    }
    const attachmentRefs = input.attachments === undefined ? [] : this.tools.resolve(device, group.id, input.attachments, targets)
    if (!direct) {
      const { parseAgentAssignments, inspectAgentAssignments } = await import('../collaboration/agent-assignments.mjs')
      if (inspectAgentAssignments(input.text, group.agentKinds).incomplete) fail(400, 'incomplete-assignment')
      const plan = parseAgentAssignments(input.text, group.agentKinds)
      if (plan && (mode !== 'manual' || plan.length !== targets.length || plan.some(step => !targets.includes(step.kind)))) fail(400, 'recipient-assignment-conflict')
    }
    if (input.mode || this.enqueueNative && this.nativeStatus(group.id)?.source === 'relay') return publicReceipt(await this.followups.submit(device, input, group, targets, mode, attachmentRefs, fingerprint))
    if (this.locks.has(group.id) || this.workspace().isGroupBusy(group.id) || this.followups.has(group.id)) fail(409, 'conversation-running')
    this.locks.add(group.id)
    try {
      if (await this.linkedBusy(group.id)) fail(409, 'conversation-running')
      // Recheck authorization and the busy state after asynchronous host checks.
      const current = this.scope(this.authorizeById(device.id), group.id)
      if (targets.some(kind => !current.agentKinds.includes(kind))) fail(409, 'recipients-changed')
      if (this.workspace().isGroupBusy(group.id)) fail(409, 'conversation-running')
      if (this.data.requests.length >= 10000) fail(507, 'request-store-full')
      const record = { requestId: input.requestId, deviceId: device.id, groupId: group.id, fingerprint,
        state: 'accepted', createdAt: this.now(), runId: '', messageId: '', targetKinds: [...targets], executionMode: mode }
      this.data.requests.push(record)
      try { this.save() } catch (error) { this.data.requests.pop(); throw error }
      const job = Promise.resolve().then(() => {
        const current = this.scope(this.authorizeById(device.id), group.id)
        if (targets.some(kind => !current.agentKinds.includes(kind))) fail(409, 'recipients-changed')
        this.tools.group(device, group.id)
        const execution = this.workspace().sendMessage({ groupId: group.id, text: input.text, attachments: attachmentRefs, targetKinds: [...targets],
          routingMode: 'explicit', mode, protocol: direct ? 'legacy' : 'v4',
          ...(mode === 'auto' ? { maxRounds: 3, unlimitedRounds: false, discussionStyle: 'sequential' } : {}) })
        const reservation = this.workspace().preparingRuns?.get(group.id) || this.workspace().activeRuns?.get(group.id)
        if (reservation) record.runId = reservation.runId
        try { this.save() } catch { record.error = 'receipt-persist-failed' }
        // Attach rejection handling before persisting the correlation record.
        return Promise.resolve(execution).then(() => this.finish(record, 'completed'), () => this.finish(record, 'failed'))
      }).catch(() => this.finish(record, 'failed')).finally(() => {
        this.jobs.delete(job); this.locks.delete(group.id)
        if (record.state !== 'completed') this.followups.pauseGroup(group.id)
        this.followups.schedule()
      })
      this.jobs.add(job)
      this.publish('receipt', group.id, { receipt: publicReceipt(record) })
      return publicReceipt(record)
    } catch (error) { this.locks.delete(group.id); throw error }
  }
  authorizeById(deviceId) {
    const device = this.data.devices.find(d => d.id === deviceId)
    if (!this.data.enabled || !device) fail(401, 'device-required')
    return device
  }
  finish(record, state) {
    const run = this.workspace().runLedger?.get?.(record.runId)
      || this.workspace().snapshot().runs.find(r => r.runId === record.runId)
    record.state = terminal.has(run?.status) ? run.status : state
    // A fulfilled workspace operation can still contain a failed Agent turn.
    // Preserve that outcome instead of reporting a successful mobile send.
    if (record.state === 'completed' && terminal.has(record.agentStatus)) record.state = record.agentStatus
    if (record.state === 'completed' && Object.values(record.agentStatuses || {}).some(status => status !== 'completed' && terminal.has(status))) {
      record.state = Object.values(record.agentStatuses).includes('completed') ? 'partial' : 'failed'
    }
    record.messageId = run?.taskId || record.messageId
    if (record.state === 'failed') record.error = 'execution-failed'
    try { this.save() } catch { record.state = 'interrupted'; record.error = 'receipt-persist-failed' }
    this.publish('receipt', record.groupId, { receipt: publicReceipt(record) })
  }
  async start() {
    if (this.server) return
    const server = http.createServer((req, res) => { void this.handle(req, res) })
    server.requestTimeout = 15000; server.headersTimeout = 10000
    this.server = server
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(this.port, '127.0.0.1', resolve) })
    } catch (error) { this.server = null; throw error }
    this.port = server.address().port
    const ws = this.workspace()
    const changed = () => {
      this.followups.schedule()
      for (const record of this.data.requests) if (!terminal.has(record.state) && record.runId) {
        const run = ws.preparingRuns.get(record.groupId) || ws.activeRuns.get(record.groupId)
        if (run?.runId !== record.runId) continue
        if (run?.taskId) record.messageId = run.taskId
      }
      if (!this.changeTimer) this.changeTimer = setTimeout(() => {
        this.changeTimer = null
        // Only displayed conversations need invalidation. All-scope access
        // never creates a stream or loads history for every conversation.
        for (const groupId of new Set([...this.clients].map(client => client.groupId))) this.publish('changed', groupId)
      }, 100)
    }
    const runEvent = event => {
      if (!this.allows(event.groupId)) return
      if (event.type === 'status' && event.id === 'agent') {
        const record = this.data.requests.find(r => r.runId === event.runId && r.groupId === event.groupId && !terminal.has(r.state))
        if (record) {
          record.agentStatuses ||= {}
          record.agentStatuses[event.agentRunId || event.agentKind || 'agent'] = event.status
          if ((record.targetKinds || []).length <= 1) record.agentStatus = event.status
        }
      }
      const publicEvent = publicRunEvent(event)
      if (publicEvent) this.publish('run-event', event.groupId, { event: publicEvent })
    }
    ws.on('changed', changed); ws.on('run-event', runEvent)
    this.unsubscribe = () => { ws.off('changed', changed); ws.off('run-event', runEvent) }
    this.followups.schedule(1500)
  }
  async close() {
    this.followups.close()
    this.tools.uploads.clear()
    this.tools.previews.clear()
    this.tools.decodeImage?.close?.()
    clearTimeout(this.presencePersistTimer); this.presencePersistTimer = null
    clearTimeout(this.changeTimer); this.changeTimer = null
    this.pairing = null; this.unsubscribe?.(); this.unsubscribe = null
    for (const client of this.clients) client.res.end()
    this.clients.clear()
    const server = this.server; this.server = null
    if (server) { server.closeIdleConnections(); await new Promise(resolve => server.close(resolve)) }
  }
  async body(req, binary = false) {
    let size = 0; const parts = []
    for await (const part of req) { size += part.length; if (size > (binary ? 1024 * 1024 : 70000)) fail(413, 'body-too-large'); parts.push(part) }
    if (binary) return Buffer.concat(parts)
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) } catch { fail(400, 'invalid-json') }
  }
  async handle(req, res) {
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(value)) }
    try {
      // This loopback endpoint is a machine protocol, not a browser API.
      if (req.headers.origin) fail(403, 'origin-denied')
      const url = new URL(req.url, 'http://localhost'), path = url.pathname
      if (req.method === 'GET' && (path === '/v1/health' || path === '/api/mobile/v1/health')) {
        json(200, { protocol: 'veil-mobile', version: 1, capabilities: ['group-create-v1', 'attachments-v1', 'models-v1', 'agent-catalog-v1', 'followups-v1', 'image-preview-v1', 'upload-large-chunk-v1', 'codex-relay-live-v2', 'codex-public-results-v3', 'codex-native-queue-v1'] }); return
      }
      if (req.method === 'POST' && path === '/v1/pair') { json(200, this.pair(await this.body(req))); return }
      const token = String(req.headers.authorization || '').replace(/^Bearer /, ''), device = this.authorize(token)
      if (req.method === 'POST' && path === '/v1/presence') {
        if (!fields(await this.body(req), [])) fail(400, 'invalid-presence')
        this.touchDevice(device); json(200, { online: true, at: device.lastSeenAt }); return
      }
      if (req.method === 'GET' && path === '/v1/capabilities') { json(200, this.tools.capabilities(device, url.searchParams.get('groupId'))); return }
      if (req.method === 'POST' && path === '/v1/models/get') { json(200, await this.tools.models(device, await this.body(req))); return }
      if (req.method === 'POST' && path === '/v1/models/set') { json(200, await this.tools.models(device, await this.body(req), true)); return }
      if (req.method === 'POST' && path === '/v1/upload/begin') { json(200, this.tools.begin(device, await this.body(req))); return }
      if (req.method === 'POST' && path === '/v1/upload/finish') { json(200, this.tools.finish(device, await this.body(req))); return }
      if (req.method === 'POST' && path === '/v1/upload/abort') { json(200, this.tools.abort(device, await this.body(req))); return }
      if (req.method === 'POST' && path === '/v1/upload/chunk') {
        const bytes = await this.body(req, true)
        json(200, this.tools.chunk(this.authorize(token), url.searchParams.get('uploadId'), url.searchParams.get('groupId'), Number(url.searchParams.get('offset')), bytes)); return
      }
      if (req.method === 'GET' && path === '/v1/attachment') {
        if (url.searchParams.get('preview') === '1') {
          const value = await this.tools.preview(device, url.searchParams.get('groupId'), url.searchParams.get('id'))
          res.writeHead(200, { 'content-type': value.mimeType, 'content-length': value.bytes.length,
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(value.bytes)
        } else if (url.searchParams.get('download') === '1') {
          const value = this.tools.readBytes(device, url.searchParams.get('groupId'), url.searchParams.get('id'))
          const name = encodeURIComponent(value.metadata.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': value.bytes.length,
            'content-disposition': "attachment; filename=\"attachment\"; filename*=UTF-8''" + name,
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(value.bytes)
        } else json(200, this.tools.read(device, url.searchParams.get('groupId'), url.searchParams.get('id')))
        return
      }
      if (req.method === 'GET' && path === '/v1/group-options') { json(200, this.groupOptions(device)); return }
      if (req.method === 'POST' && path === '/v1/groups') { json(200, this.createGroup(device, await this.body(req))); return }
      if (req.method === 'GET' && path === '/v1/conversations') { json(200, this.list(device)); return }
      if (req.method === 'GET' && path === '/v1/snapshot') {
        const groupId = url.searchParams.get('groupId')
        this.scope(device, groupId)
        await this.hydrateConversation(groupId)
        json(200, this.snapshot(this.authorize(token), groupId)); return
      }
      if (req.method === 'GET' && path === '/v1/receipt') { json(200, this.request(device, url.searchParams.get('requestId'))); return }
      if (req.method === 'POST' && path === '/v1/send') { json(202, await this.send(device, await this.body(req))); return }
      if (req.method === 'GET' && path === '/v1/events') {
        const groupId = url.searchParams.get('groupId'); this.scope(device, groupId)
        const cursor = Number(url.searchParams.get('cursor') || 0)
        if (!Number.isSafeInteger(cursor) || cursor < 0) fail(400, 'invalid-cursor')
        const epoch = url.searchParams.get('epoch'), client = { token, groupId, res }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
        this.clients.add(client)
        if (epoch !== this.epoch || cursor > this.seq || cursor < (this.events[0]?.event.seq || this.seq + 1) - 1) this.writeEvent(client, { type: 'resync', epoch: this.epoch, cursor: this.seq })
        else for (const { event } of this.events) if (event.seq > cursor && event.groupId === groupId) this.writeEvent(client, event)
        this.writeEvent(client, { type: 'ready', epoch: this.epoch, cursor: this.seq })
        const timer = setInterval(() => this.writeEvent(client, { type: 'heartbeat', epoch: this.epoch, cursor: this.seq }), 15000)
        res.on('close', () => { clearInterval(timer); this.clients.delete(client) }); return
      }
      fail(404, 'not-found')
    } catch (error) {
      if (!res.headersSent) json(error.status || 503, { error: error.code || 'remote-unavailable' })
      else res.end()
    }
  }
}
module.exports = { VeilMobileService }
