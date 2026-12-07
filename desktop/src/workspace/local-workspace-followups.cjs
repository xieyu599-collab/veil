const { randomUUID } = require('node:crypto')

const KEYS = new Set(['groupId', 'text', 'targetKinds', 'mentionedAgentKinds', 'skillHints', 'knowledgeBaseHints', 'attachments',
  'mode', 'maxRounds', 'unlimitedRounds', 'protocol', 'discussionStyle', 'deliveryTaskId', 'historyContext'])
const metadata = ({ id, name, mimeType, size }) => ({ id, name, mimeType, size })
const boundary = group => JSON.stringify([group.workdir, group.allowWrite, group.agentPermissionModes, group.agentKinds, group.directAgentKind])

// Process-local, explicit follow-ups. No polling, provider overrides or automatic
// recovery after app exit. Failed/stopped runs leave remaining messages paused.
class LocalWorkspaceFollowups {
  constructor(workspace) { this.workspace = workspace; this.items = []; this.draining = new Set() }
  controller(groupId) { return this.workspace.activeRuns.get(groupId) || this.workspace.preparingRuns.get(groupId) }
  snapshot() { return this.items.map(({ id, input, status }) => ({ id, groupId: input.groupId, text: input.text,
    attachments: input.attachments, targetKinds: input.targetKinds, status })) }

  async enqueue(input, runId) {
    const w = this.workspace
    if (!input || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).some(key => !KEYS.has(key))
      || typeof input.text !== 'string' || input.text.length > 32000 || input.text.includes('\0')) throw new Error('LOCAL_MESSAGE_INVALID')
    if (w.shuttingDown) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
    const group = w.getGroup(input.groupId), controller = this.controller(group.id)
    if (!controller || controller.runId !== runId || controller.signal.aborted || controller.finished) throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    if (this.items.filter(item => item.input.groupId === group.id).length >= 10) throw new Error('LOCAL_FOLLOWUP_LIMIT')
    const permission = boundary(group)
    const request = structuredClone(input)
    if (JSON.stringify(request).length > 256 * 1024) throw new Error('LOCAL_MESSAGE_INVALID')
    const validated = w.messageSubmission.validateInput(group, request)
    const prepared = await w.messageSubmission.preflight(group, validated.targetKinds, request, new AbortController())
    if (this.controller(group.id) !== controller || controller.signal.aborted || controller.finished || boundary(w.getGroup(group.id)) !== permission) {
      throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    }
    if (this.items.filter(item => item.input.groupId === group.id).length >= 10) throw new Error('LOCAL_FOLLOWUP_LIMIT')
    const item = { id: `followup-${randomUUID()}`, status: 'queued', permission,
      // Preserve the task so history uses the latest saved permission at dispatch.
      input: { ...request, text: request.text, targetKinds: validated.targetKinds, attachments: prepared.attachments.map(metadata),
        skillHints: prepared.skillHints, knowledgeBaseHints: (request.knowledgeBaseHints || []).map(({ kind, targetKinds }) => ({ kind, targetKinds })) } }
    this.items.push(item)
    w.emitChanged()
    void this.drain(group.id, controller).catch(() => this.pause(group.id))
    return item.id
  }

  cancel(groupId, id) {
    const item = this.items.find(item => item.id === id && item.input.groupId === groupId && item.status !== 'sending')
    if (!item) throw new Error('LOCAL_FOLLOWUP_UNAVAILABLE')
    this.items.splice(this.items.indexOf(item), 1)
    this.workspace.emitChanged()
    return structuredClone(item.input)
  }

  pause(groupId) {
    for (const item of this.items) if (item.input.groupId === groupId) item.status = 'paused'
    this.workspace.emitChanged()
  }

  async drain(groupId, previous) {
    if (this.draining.has(groupId)) return
    this.draining.add(groupId)
    const w = this.workspace
    try {
      await previous.done
      while (this.items.some(item => item.input.groupId === groupId)) {
        if (previous.terminalOutbox?.status !== 'completed' || w.shuttingDown || w.isGroupBusy(groupId)) return this.pause(groupId)
        const item = this.items.find(item => item.input.groupId === groupId)
        if (item.status !== 'queued' || boundary(w.getGroup(groupId)) !== item.permission) return this.pause(groupId)
        item.status = 'sending'
        const pending = w.sendMessage(item.input)
        const current = this.controller(groupId)
        // The normal send path owns validation, reservation, permissions and execution.
        try { await pending } catch { return this.pause(groupId) }
        this.items = this.items.filter(candidate => candidate !== item)
        w.emitChanged()
        if (!current) return this.pause(groupId)
        await current.done
        previous = current
      }
    } finally { this.draining.delete(groupId) }
  }
}

module.exports = { LocalWorkspaceFollowups }
