// Mobile commands stay in the local main process. An acknowledged command is
// persisted before execution; uncertain commands are never replayed on restart.
const { metadata } = require('./mobile-tools.cjs')
const { pathIdentity } = require('../security/equivalent-path.cjs')
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }) }
const permission = group => JSON.stringify([pathIdentity(group.workdir), group.allowWrite, group.agentPermissionModes, group.agentKinds, group.directAgentKind])
const pending = record => record.mobileCommand && ['accepted', 'queued'].includes(record.state) && !record.dispatched
const nativePending = record => record.nativeQueued && ['accepted', 'queued'].includes(record.state)

class MobileFollowups {
  constructor(service) {
    this.service = service; this.accepting = new Map(); this.executing = new Set(); this.nativeWatching = new Set(); this.watching = new WeakSet(); this.timer = null
  }
  controller(groupId) { const ws = this.service.workspace(); return ws.activeRuns?.get(groupId) || ws.preparingRuns?.get(groupId) }
  interaction(group) {
    const run = this.controller(group.id), agent = run?.agentControllers?.get('codex')?.agentController
    return { queue: true, canSteer: group.conversationType === 'direct' && group.directAgentKind === 'codex'
      && Boolean(run && !run.signal?.aborted && !run.finished && agent?.interactive?.steer && !agent.signal?.aborted), runId: run?.runId || '',
      ...(this.service.enqueueNative && this.service.nativeStatus(group.id)?.source === 'relay' ? { nativeQueue: true } : {}) }
  }
  has(groupId) { return this.executing.has(groupId) || this.service.data.requests.some(r => r.groupId === groupId && pending(r)) }
  schedule(delay = 0) {
    if (this.timer || !this.service.server || !this.service.data.enabled) return
    this.timer = setTimeout(() => { this.timer = null; void this.drain() }, delay)
    this.timer.unref?.()
  }
  close() { clearTimeout(this.timer); this.timer = null }
  snapshot(device, groupId) {
    return this.service.data.requests.filter(r => r.deviceId === device.id && r.groupId === groupId && r.mobileCommand && !r.messageId)
      .slice(-20).map(r => ({ id: 'mobile:' + r.requestId, requestId: r.requestId, content: r.mobileCommand.text,
        createdAt: r.createdAt, state: r.state, deliveryMode: r.deliveryMode, error: r.error || '',
        attachments: r.mobileCommand.attachments.map(id => this.service.data.attachments?.find(a => a.id === id && a.deviceId === r.deviceId && a.groupId === groupId)).filter(Boolean).map(metadata) }))
  }
  async submit(device, input, group, targets, executionMode, attachments, fingerprint) {
    const previous = this.accepting.get(group.id) || Promise.resolve()
    const operation = previous.catch(() => {}).then(async () => {
      const s = this.service, ws = s.workspace()
      const existing = s.data.requests.find(r => r.deviceId === device.id && r.requestId === input.requestId)
      if (existing) { if (existing.fingerprint !== fingerprint) fail(409, 'request-conflict'); return existing }
      group = s.scope(s.authorizeById(device.id), group.id)
      if (targets.some(kind => !group.agentKinds.includes(kind))) fail(409, 'recipients-changed')
      if (s.data.requests.length >= 10000) fail(507, 'request-store-full')
      if (s.data.requests.filter(r => r.groupId === group.id && (pending(r) || nativePending(r))).length >= 10) fail(429, 'followup-limit')
      const interaction = this.interaction(group), queued = this.has(group.id) || ws.isGroupBusy(group.id) || s.locks.has(group.id)
        || s.nativeStatus(group.id)?.running === true
      const record = { requestId: input.requestId, deviceId: device.id, groupId: group.id, fingerprint,
        state: queued ? 'queued' : 'accepted', deliveryMode: queued ? 'queued' : 'message', createdAt: s.now(),
        runId: '', messageId: '', targetKinds: [...targets], executionMode,
        mobileCommand: { text: input.text, attachments, permission: permission(group),
          ...(s.enqueueNative && s.nativeStatus(group.id)?.source === 'relay' ? { native: true } : {}) } }
      s.data.requests.push(record)
      try { s.save() } catch (error) { s.data.requests.pop(); throw error }
      // Attachments and explicit queue mode use a new turn. Never interrupt or
      // resend a running Agent to simulate steering.
      if (!record.mobileCommand.native && input.mode === 'steer' && !attachments.length && interaction.canSteer && !this.hasEarlier(record)) {
        const controller = this.controller(group.id)
        record.dispatched = true; record.state = 'accepted'; record.runId = interaction.runId; record.deliveryMode = 'steering'
        try { s.save() } catch { this.pause(record, 'receipt-persist-failed'); return record }
        try {
          await ws.steer(group.id, interaction.runId, input.text)
          record.messageId = controller?.agentControllers?.get('codex')?.agentController?.lastSteeredMessageId || ''
          if (!record.messageId) throw new Error('steering-unconfirmed')
          record.state = 'completed'; record.deliveryMode = 'steered'; delete record.mobileCommand
        } catch (error) {
          // Only this explicit provider rejection guarantees no delivery.
          if (error.message === 'LOCAL_AGENT_STEER_UNAVAILABLE') {
            record.dispatched = false; record.runId = ''; record.state = 'queued'; record.deliveryMode = 'queued'
          } else { record.state = 'interrupted'; record.error = 'steering-unconfirmed' }
        }
        s.save()
      }
      s.publish('receipt', group.id, { receipt: s.receipt(record) }); this.schedule()
      return record
    })
    this.accepting.set(group.id, operation)
    try { return await operation } finally { if (this.accepting.get(group.id) === operation) this.accepting.delete(group.id) }
  }
  hasEarlier(record) { return this.service.data.requests.some(r => r !== record && r.groupId === record.groupId && pending(r)) }
  async drain() {
    const s = this.service
    for (const record of s.data.requests.filter(nativePending)) {
      if (!s.nativeDelivery || this.nativeWatching.has(record.groupId)) continue
      this.nativeWatching.add(record.groupId)
      const job = this.observeNative(record).finally(() => { this.nativeWatching.delete(record.groupId); s.jobs.delete(job); this.schedule(1500) })
      s.jobs.add(job)
    }
    const groups = new Set(s.data.requests.filter(pending).map(r => r.groupId))
    for (const groupId of groups) {
      if (this.executing.has(groupId) || this.accepting.has(groupId) || !s.server || !s.data.enabled) continue
      const run = this.controller(groupId)
      if (s.workspace().isGroupBusy(groupId) || s.locks.has(groupId)) {
        if (run?.done && !this.watching.has(run)) {
          this.watching.add(run)
          void Promise.resolve(run.done).catch(() => {}).then(() => {
            if (run.terminalOutbox?.status && run.terminalOutbox.status !== 'completed') this.pauseGroup(groupId)
            this.schedule()
          })
        }
        continue
      }
      const record = s.data.requests.find(r => r.groupId === groupId && pending(r))
      this.executing.add(groupId)
      const job = this.dispatch(record).finally(() => { this.executing.delete(groupId); s.jobs.delete(job); this.schedule() })
      s.jobs.add(job)
    }
  }
  async dispatch(record) {
    const s = this.service
    try {
      if (!record.mobileCommand.native && await s.linkedBusy(record.groupId)) {
        const changed = record.state !== 'queued' || record.deliveryMode !== 'queued'
        record.state = 'queued'; record.deliveryMode = 'queued'; s.save()
        if (changed) s.publish('receipt', record.groupId, { receipt: s.receipt(record) })
        // External VS Code runs have no local run.done promise. Poll while a
        // command waits, without interrupting the native writer or busy-spinning.
        this.schedule(1500)
        return
      }
      const device = s.authorizeById(record.deviceId), group = s.scope(device, record.groupId), command = record.mobileCommand
      if (!s.server || !s.data.enabled) return
      if (permission(group) !== command.permission) { this.pause(record, 'conversation-changed'); return }
      if (s.workspace().isGroupBusy(group.id) || s.locks.has(group.id)) { record.state = 'queued'; record.deliveryMode = 'queued'; s.save(); return }
      // Re-resolve scoped attachment IDs and current group authorization at use.
      const attachments = command.attachments.length ? s.tools.resolve(device, group.id, command.attachments, record.targetKinds) : []
      if (command.native) {
        // A durable pre-send fence prevents uncertain writes being replayed.
        record.dispatched = true; record.state = 'accepted'; record.deliveryMode = 'native-submitting'; s.save()
        const clientId = require('node:crypto').createHash('sha256').update(record.deviceId + ':' + record.requestId).digest('hex')
        record.nativeClientId = clientId
        try {
          const result = await s.enqueueNative(group.id, clientId, command.text, attachments.length ? s.tools.store().resolve(attachments) : [])
          record.nativeQueueId = result.queueId; record.nativeQueued = true; record.state = 'queued'; record.deliveryMode = 'native-queued'
          s.save(); s.publish('receipt', group.id, { receipt: s.receipt(record) }); this.schedule(1500)
        } catch { this.pause(record, 'native-delivery-unconfirmed') }
        return
      }
      record.dispatched = true; record.state = 'accepted'; s.save()
      const execution = Promise.resolve(s.workspace().sendMessage({ groupId: group.id, text: command.text, attachments,
        targetKinds: [...record.targetKinds], routingMode: 'explicit', mode: record.executionMode,
        protocol: group.conversationType === 'direct' ? 'legacy' : 'v4',
        ...(record.executionMode === 'auto' ? { maxRounds: 3, unlimitedRounds: false, discussionStyle: 'sequential' } : {}) }))
      // Once execution has started, a receipt write failure must not abandon
      // its rejection handler or release the queue before that turn finishes.
      execution.catch(() => {})
      const run = this.controller(group.id)
      record.runId = run?.runId || ''; if (run?.taskId) record.messageId = run.taskId
      let persisted = true
      try { s.save() } catch { persisted = false; record.error = 'receipt-persist-failed' }
      s.publish('receipt', group.id, { receipt: s.receipt(record) })
      await execution
      if (!persisted) { this.pause(record, 'receipt-persist-failed'); this.pauseGroup(record.groupId); return }
      s.finish(record, 'completed')
      if (record.state !== 'completed') this.pauseGroup(record.groupId)
    } catch (error) { this.pause(record, ['device-required', 'conversation-denied', 'conversation-unavailable'].includes(error.code) ? error.code : 'execution-failed'); this.pauseGroup(record.groupId) }
  }
  async observeNative(record) {
    const s = this.service
    try {
      // This only observes an acknowledged native submission, or starts that
      // exact queued ID once the real writer is free. It never submits again.
      const result = await s.nativeDelivery(record.groupId, record.nativeClientId, record.nativeQueueId, record.nativeTurnId || '')
      if (!s.server || !nativePending(record)) return
      const before = JSON.stringify([record.state, record.messageId, record.deliveryMode, record.nativeTurnId])
      record.state = result.state; record.messageId = result.messageId || record.messageId; record.nativeTurnId = result.turnId || record.nativeTurnId
      record.deliveryMode = result.state === 'queued' ? result.waitingOwner ? 'native-waiting-owner' : 'native-queued' : 'native-received'
      if (['failed', 'interrupted'].includes(result.state)) record.error = result.error || 'native-execution-failed'
      if (!['queued', 'accepted'].includes(result.state)) delete record.mobileCommand
      if (before !== JSON.stringify([record.state, record.messageId, record.deliveryMode, record.nativeTurnId])) { s.save(); s.publish('receipt', record.groupId, { receipt: s.receipt(record) }) }
    } catch { /* A read outage cannot turn an acknowledged send into a resend. */ }
  }
  pauseGroup(groupId) { for (const record of this.service.data.requests) if (record.groupId === groupId && pending(record)) this.pause(record, 'previous-run-incomplete') }
  pause(record, error) {
    record.state = error === 'native-delivery-unconfirmed' ? 'interrupted' : 'failed'; record.error = error
    try { this.service.save() } catch { record.state = 'interrupted'; record.error = 'receipt-persist-failed' }
    this.service.publish('receipt', record.groupId, { receipt: this.service.receipt(record) })
  }
}
module.exports = { MobileFollowups }
