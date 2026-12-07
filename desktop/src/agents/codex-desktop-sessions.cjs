const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { isAccountUsageLimit } = require('../runs/failure-signals.cjs')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')
const { desktopCodexExecutables } = require('./codex-desktop-runtime.cjs')
const { readCodexHistory } = require('./codex-history-client.cjs')
const { equivalentPath } = require('../security/equivalent-path.cjs')

const THREAD_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const hash = value => createHash('sha256').update(value).digest('hex')
const failure = code => new Error(`LOCAL_CODEX_DESKTOP_${code}`)
const execFileAsync = promisify(execFile)
const LIVE_EARLIER = 'veil-native-earlier'

async function nativeWriterBusy(runtime, threadId) {
  if (!THREAD_ID.test(threadId)) throw failure('INVALID')
  const lockPath = path.join(runtime.home, 'thread-writer-locks', `${threadId}.lock`)
  if (!fs.existsSync(lockPath)) return false
  if (process.platform !== 'win32') throw failure('UNAVAILABLE')
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$stream = $null',
    'try {',
    '  $stream = [System.IO.File]::Open($env:VEIL_CODEX_LOCK_PATH, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::ReadWrite)',
    '  try { $stream.Lock(0, 1); $stream.Unlock(0, 1); Write-Output "available" }',
    '  catch [System.IO.IOException] { Write-Output "busy" }',
    '} finally { if ($null -ne $stream) { $stream.Dispose() } }',
  ].join('\n')
  try {
    const result = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, VEIL_CODEX_LOCK_PATH: lockPath }, windowsHide: true, timeout: 10000, maxBuffer: 65536,
    })
    const status = result.stdout.trim()
    if (!['available', 'busy'].includes(status)) throw failure('UNAVAILABLE')
    return status === 'busy'
  } catch { throw failure('UNAVAILABLE') }
}

// Native replies and runtime locations stay in the main process.
function nativeRequest(runtime, method, params, options = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, CODEX_HOME: runtime.home }
    delete env.CODEX_THREAD_ID
    let child, buffer = '', bytes = 0, settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child?.stdin?.end()
      child?.kill()
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(failure('UNAVAILABLE')), options.timeoutMs || 20000)
    const send = message => child.stdin.write(JSON.stringify(message) + '\n')
    try {
      child = (options.spawnFn || spawn)(runtime.executable, ['app-server'], {
        env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
      })
      child.on('error', () => finish(failure('UNAVAILABLE')))
      child.on('close', () => finish(failure('UNAVAILABLE')))
      child.stdin.on('error', () => finish(failure('UNAVAILABLE')))
      child.stderr.on('data', () => {})
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 32 * 1024 * 1024) return finish(failure('HISTORY_LIMIT'))
        buffer += chunk
        let end
        while (!settled && (end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end)
          buffer = buffer.slice(end + 1)
          let message
          try { message = JSON.parse(line) } catch { continue }
          if (message.method && Object.hasOwn(message, 'id')) {
            send({ id: message.id, error: { code: -32601, message: 'History requests only' } })
          } else if ([1, 2].includes(message.id) && message.error) {
            finish(failure('UNAVAILABLE'))
          } else if (message.id === 1) {
            send({ method: 'initialized', params: {} })
            send({ id: 2, method, params })
          } else if (message.id === 2) finish(null, message.result)
        }
      })
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'veil_desktop_sessions', version: '1.0.0' } } })
    } catch { finish(failure('UNAVAILABLE')) }
  })
}

function discoverRuntimes(home, localAppData) {
  const executables = desktopCodexExecutables(localAppData)
  if (!executables.length) return []
  return fs.readdirSync(home, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\.codex(?:[-.][a-z0-9_-]+)?$/i.test(entry.name))
    .map(entry => path.join(home, entry.name))
    .filter(directory => fs.existsSync(path.join(directory, 'sessions')))
    .slice(0, 8).map(directory => ({ home: directory, executable: executables[0] }))
}

function busyThread(thread) {
  return thread?.status?.type === 'active'
    || (thread?.turns || []).some(turn => turn.status === 'inProgress')
}

function historyMessages(thread, groupId, existing = [], localTurns = {}) {
  const rows = []
  const seen = new Set()
  const groupMessages = existing.filter(message => message.groupId === groupId && !seen.has(message.id) && seen.add(message.id))
  const quotaUsers = new Set(Object.values(localTurns).filter(id => {
    const turns = (thread.turns || []).filter(turn => localTurns[turn.id] === id)
    return turns.length && turns.every(turn => isAccountUsageLimit(turn.error?.message, turn.error?.codexErrorInfo || turn.error?.codex_error_info))
  }))
  const retained = new Set()
  for (const turn of thread.turns || []) {
    const events = []
    const progressId = `cdx-${hash(`${thread.id}:${turn.id}:progress`).slice(0, 48)}`
    let answered = false
    const localId = localTurns[turn.id]
    const start = groupMessages.findIndex(message => message.id === localId)
    if (start >= 0) {
      if (retained.has(localId)) continue
      let end = start + 1
      while (end < groupMessages.length && groupMessages[end].role !== 'user') end++
      for (const message of groupMessages.slice(start, end)) {
        rows.push(quotaUsers.has(localId) && message.system?.key === 'system.agentCallFailed'
          && message.system.params?.reason === 'LOCAL_AGENT_PROCESS_FAILED'
          ? { ...message, content: message.content.replace('LOCAL_AGENT_PROCESS_FAILED', 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED'),
            system: { ...message.system, params: { ...message.system.params, reason: 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED' } } }
          : message)
        retained.add(message.id)
      }
      continue
    }
    for (const item of turn.items || []) {
      if (item.type === 'agentMessage' && item.phase === 'commentary') {
        if (item.text) events.push({ id: item.id, type: 'commentary', status: 'completed', summary: item.text })
        continue
      }
      if (!['userMessage', 'agentMessage'].includes(item.type)) {
        if (item.type === 'reasoning' && item.summary?.length) events.push({ type: 'reasoning_summary', status: 'completed', summary: item.summary.join('\n') })
        else if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'].includes(item.type)) events.push({
          id: item.id, type: item.status === 'inProgress' ? 'tool_start' : 'tool_result_summary', status: item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0) ? 'failed' : item.status === 'inProgress' ? 'running' : item.status === 'interrupted' ? 'interrupted' : 'completed',
          title: item.command || item.tool || item.type,
          detail: item.aggregatedOutput || item.changes?.map(v => v.path).join('\n') || '',
        })
        continue
      }
      const content = item.type === 'userMessage'
        ? (item.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n')
        : item.text
      if (typeof content !== 'string' || !content.trim()) continue
      if (item.type === 'agentMessage') answered = true
      const id = item.type === 'userMessage' && item.clientId ? `cdx-${hash(`${thread.id}:client:${item.clientId}`).slice(0, 48)}`
        : item.nativeLive ? progressId : `cdx-${hash(`${thread.id}:${turn.id}:${item.id}`).slice(0, 48)}`
      rows.push({ id, groupId, role: item.type === 'userMessage' ? 'user' : 'agent',
        agentKind: item.type === 'userMessage' ? '' : 'codex',
        senderName: item.type === 'userMessage' ? 'User' : 'Codex', content,
        createdAt: new Date((turn.startedAt || thread.createdAt || 0) * 1000).toISOString(),
        ...(item.type === 'agentMessage' && events.length ? { trace: { runId: `cdx-native-${hash(`${thread.id}:${turn.id}`).slice(0, 40)}`,
          agentRunId: id, round: 0, status: turn.status === 'inProgress' ? 'running' : turn.status === 'failed' ? 'failed' : 'completed', events: events.slice(0, 12), steps: events.splice(0) } } : {}),
      })
    }
    if (!answered && (turn.status === 'inProgress' || events.length)) rows.push({ id: progressId, groupId, role: 'agent', agentKind: 'codex', senderName: 'Codex', content: '',
      createdAt: new Date((turn.startedAt || thread.createdAt || 0) * 1000).toISOString(),
      trace: { runId: `cdx-native-${hash(`${thread.id}:${turn.id}`).slice(0, 40)}`, agentRunId: progressId,
        round: 0, status: turn.status === 'inProgress' ? 'running' : turn.status === 'completed' ? 'completed' : turn.status === 'failed' ? 'failed' : 'interrupted', events: events.slice(-12), steps: events } })
  }
  // Keep locally submitted or failed turns that have no native counterpart yet.
  if (thread.partial) {
    const seen = new Set(rows.map(row => row.id))
    const progressIds = new Set((thread.turns || []).map(turn => `cdx-${hash(`${thread.id}:${turn.id}:progress`).slice(0, 48)}`))
    const replaced = new Set(thread.replacedMessageIds || [])
    rows.unshift(...groupMessages.filter(message => message.id.startsWith('cdx-') && !seen.has(message.id) && !progressIds.has(message.id) && !replaced.has(message.id)))
  }
  rows.push(...groupMessages.filter(message => !message.id.startsWith('cdx-') && !retained.has(message.id)))
  return rows
}

class CodexDesktopSessions {
  constructor(options) {
    this.workspace = options.getWorkspace
    this.request = options.request || nativeRequest
    this.writerBusy = options.writerBusy || nativeWriterBusy
    this.runtimes = options.runtimes || (() => discoverRuntimes(options.home, options.localAppData))
    this.resolveEnvironment = options.resolveEnvironment
    this.resolveRuntime = options.resolveRuntime
    this.readHistory = options.readHistory || readCodexHistory
    this.pages = new Map()
    this.storagePath = options.storagePath
    this.links = {}
    this.continuations = {}
    this.running = new Set()
    this.externalRunning = new Set()
    this.refreshing = new Map()
    this.observed = new Map()
    this.liveTails = new Map()
    this.recentHistory = new Map()
    this.mutating = false
    try {
      const saved = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      if (saved.version === 1 && saved.links && typeof saved.links === 'object' && !Array.isArray(saved.links)) {
        this.links = Object.fromEntries(Object.entries(saved.links).filter(([id, link]) =>
          typeof id === 'string' && link && THREAD_ID.test(link.threadId)
          && path.isAbsolute(link.home || '') && path.isAbsolute(link.executable || '')
          && link.localTurns && typeof link.localTurns === 'object' && !Array.isArray(link.localTurns)))
        this.continuations = Object.fromEntries(Object.entries(saved.continuations || {}).filter(([id, entry]) =>
          THREAD_ID.test(id) && entry && typeof entry.sourceGroupId === 'string' && typeof entry.userId === 'string'))
      }
    } catch { /* first use */ }
  }

  save() { atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, links: this.links, continuations: this.continuations })) }
  runtimeId(runtime) { return hash(`${runtime.home}:${runtime.executable}`).slice(0, 24) }
  linked(groupId) {
    return Boolean(this.links[groupId] || this.workspace()?.state.groups.find(group => group.id === groupId)?.codexDesktopThreadId)
  }
  relayContinuation(groupId) { return Boolean(this.continuations[groupId]) }
  quotaExhausted(groupId) {
    const rows = this.workspace().state.messages.filter(message => message.groupId === groupId)
    const lastUser = rows.findLastIndex(message => message.role === 'user')
    return lastUser >= 0 && rows.slice(lastUser + 1).some(message => message.system?.key === 'system.agentCallFailed'
      && message.system.params?.reason === 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED')
      && !rows.slice(lastUser + 1).some(message => message.role === 'agent' && message.content?.trim())
  }
  source(groupId) { return this.links[groupId]?.source || (this.links[groupId] ? 'account' : '') }
  async enqueueNative(groupId, clientId, text, attachments = []) {
    const link = this.links[groupId], group = this.workspace().state.groups.find(row => row.id === groupId)
    if (link?.source !== 'relay' || !group || !/^[a-f0-9]{64}$/.test(clientId)) throw failure('INVALID')
    if (!equivalentPath(group.workdir, (await this.readLive(groupId, link)).cwd)) throw failure('DIRECTORY')
    const input = [{ type: 'text', text }]
    for (const attachment of attachments) {
      if (!attachment || !path.isAbsolute(attachment.path || '')) throw failure('INVALID')
      if (attachment.mimeType?.startsWith('image/')) input.push({ type: 'localImage', path: attachment.path })
      else input[0].text += `\n\n[Attached file: ${attachment.path}]`
    }
    return this.readHistory(link, 'native-enqueue', { threadId: link.threadId, clientId, input })
  }
  async nativeDelivery(groupId, clientId, queueId, knownTurnId = '') {
    const link = this.links[groupId]
    if (link?.source !== 'relay') throw failure('INVALID')
    await this.refresh(groupId)
    const turns = this.liveTails.get(groupId)?.turns || []
    const turn = turns.find(t => t.id === knownTurnId || t.items.some(i => i.type === 'userMessage' && i.clientId === clientId))
    if (turn) return { state: turn.status === 'inProgress' ? 'accepted' : turn.status === 'completed' ? 'completed' : turn.status === 'failed' ? 'failed' : 'interrupted',
      turnId: turn.id, messageId: `cdx-${hash(`${link.threadId}:client:${clientId}`).slice(0, 48)}` }
    if (await this.writerBusy(link, link.threadId)) return { state: 'queued', waitingOwner: !this.externalRunning.has(groupId) }
    const executionEnvironment = this.resolveEnvironment ? await this.resolveEnvironment(link) : undefined
    const result = await this.readHistory({ ...link, executionEnvironment }, 'native-pump', { threadId: link.threadId, queueId, clientId })
    await this.refresh(groupId)
    const delivered = (this.liveTails.get(groupId)?.turns || []).find(t => t.items.some(i => i.type === 'userMessage' && i.clientId === clientId))
    if (delivered) return { state: delivered.status === 'completed' ? 'completed' : delivered.status === 'inProgress' ? 'accepted' : 'interrupted', turnId: delivered.id,
      messageId: `cdx-${hash(`${link.threadId}:client:${clientId}`).slice(0, 48)}` }
    if (result.absent) return { state: 'interrupted', error: 'native-delivery-unconfirmed' }
    return { state: result.status === 'completed' ? 'completed' : result.status === 'failed' ? 'failed' : 'interrupted', turnId: result.turnId,
      messageId: `cdx-${hash(`${link.threadId}:client:${clientId}`).slice(0, 48)}` }
  }
  status(groupId) { return { linked: this.linked(groupId), running: this.running.has(groupId) || this.externalRunning.has(groupId),
    source: this.source(groupId), hasEarlier: Boolean(this.pages.get(groupId)?.cursor),
    ...(this.quotaExhausted(groupId) ? { quotaExhausted: true } : {}),
    ...(this.relayContinuation(groupId) ? { relayContinuation: true } : {}) } }

  async prepareRelayContinuation(groupId) {
    if (this.mutating) throw failure('BUSY')
    this.mutating = true
    let created
    try {
      if ((await this.refresh(groupId)).running) throw failure('BUSY')
      const workspace = this.workspace()
      if (workspace.isGroupBusy(groupId) || this.running.has(groupId)) throw failure('BUSY')
      if (!this.links[groupId] || !this.quotaExhausted(groupId)) throw failure('INVALID')
      const source = workspace.state.groups.find(group => group.id === groupId)
      const seen = new Set()
      const rows = workspace.state.messages.filter(message => message.groupId === groupId && !seen.has(message.id) && seen.add(message.id))
      const index = rows.findLastIndex(message => message.role === 'user')
      const user = rows[index]
      const previous = Object.entries(this.continuations).find(([id, entry]) => entry.sourceGroupId === groupId && entry.userId === user.id
        && workspace.state.groups.some(group => group.id === id))
      let continuationId = previous?.[0]
      if (!continuationId) {
        created = workspace.createGroup({ name: source.name, conversationType: 'direct', directAgentKind: 'codex',
          workdir: source.workdir, allowWrite: source.allowWrite === true })
        continuationId = created.id
        workspace.conversations.commit(state => {
          for (const message of rows.slice(0, index)) {
            if (!['user', 'agent'].includes(message.role) || !message.content?.trim()) continue
            state.messages.push({ id: randomUUID(), groupId: continuationId, role: message.role,
              agentKind: message.role === 'agent' ? 'codex' : '', content: message.content,
              createdAt: message.createdAt, ...(message.attachments?.length ? { attachments: structuredClone(message.attachments) } : {}) })
          }
        })
        this.continuations[continuationId] = { sourceGroupId: groupId, userId: user.id }
        this.save()
      }
      return { groupId: continuationId, text: user.content || '', attachments: structuredClone(user.attachments || []) }
    } catch (error) {
      if (created) {
        delete this.continuations[created.id]
        try { this.save() } catch { /* the group is removed below */ }
        this.workspace().deleteGroup(created.id)
      }
      throw error
    } finally { this.mutating = false }
  }
  async read(runtime, threadId, cursor = null) {
    if (runtime.source === 'relay' && this.resolveRuntime && !fs.existsSync(runtime.executable)) {
      const available = await this.resolveRuntime(runtime)
      Object.assign(runtime, { executable: available.executable, version: available.version })
    }
    if (runtime.paginated) {
      const result = await this.readHistory(runtime, 'read', { threadId, cursor })
      if (result?.thread?.id !== threadId || !Array.isArray(result.thread.turns)) throw failure('UNAVAILABLE')
      return { ...result.thread, partial: true, nextCursor: result.nextCursor }
    }
    const result = await this.request(runtime, 'thread/read', { threadId, includeTurns: true })
    if (result?.thread?.id !== threadId || !Array.isArray(result.thread.turns)) throw failure('UNAVAILABLE')
    return result.thread
  }

  // Catalogue changes register cheap local references only. Opening a reference
  // hydrates its recent history through refresh(), on desktop or mobile.
  reconcile(runtime, entries) {
    if (this.mutating) return 0
    const workspace = this.workspace()
    if (!workspace) return 0
    const updates = []
    for (const entry of entries) {
      if (!THREAD_ID.test(entry.id || '') || !path.isAbsolute(entry.cwd || '')) continue
      const existing = Object.entries(this.links).find(([, link]) => link.home === runtime.home && link.threadId === entry.id)
      const name = String(entry.name || 'Codex').slice(0, 60)
      const updatedAt = new Date(entry.updatedAt || Date.now()).toISOString()
      if (existing) {
        const [groupId, link] = existing
        const group = workspace.state.groups.find(g => g.id === groupId)
        // A locally deleted reference stays deleted, even after restarting.
        if (!group || this.running.has(groupId) || workspace.isGroupBusy(groupId)) continue
        const previousName = link.nativeName
        if (!entry.cwdFromHeader && link.nativeCwd && equivalentPath(group.workdir, link.nativeCwd) && !equivalentPath(group.workdir, entry.cwd)) {
          updates.push(() => { group.workdir = entry.cwd }); link.nativeCwd = entry.cwd; this.catalogueDirty = true
        }
        if (group.name !== name && (!previousName || group.name === previousName)) updates.push(() => { group.name = name })
        if (group.updatedAt !== updatedAt) updates.push(() => { group.updatedAt = updatedAt })
        if (link.nativeFingerprint !== entry.fingerprint || link.nativeName !== name || link.nativeArchived !== (entry.archived === true) || link.nativeUpdatedAt !== updatedAt || link.executable !== runtime.executable || link.nativeFile !== entry.file) {
          Object.assign(link, { executable: runtime.executable, version: runtime.version, nativeFile: entry.file, nativeFingerprint: entry.fingerprint, nativeName: name, nativeArchived: entry.archived === true, nativeUpdatedAt: updatedAt })
          this.catalogueDirty = true
        }
        continue
      }
      if (entry.archived || workspace.state.groups.length + updates.length >= 2000) continue
      const groupId = randomUUID()
      const group = { id: groupId, name, topic: '', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'],
        workdir: entry.cwd, allowWrite: false, createdAt: new Date(entry.createdAt || entry.updatedAt || Date.now()).toISOString(), updatedAt,
        codexDesktopThreadId: entry.id }
      this.links[groupId] = { ...runtime, threadId: entry.id, localTurns: {}, autoDiscovered: true,
        nativeName: name, nativeCwd: entry.cwd, nativeFile: entry.file, nativeFingerprint: entry.fingerprint, nativeUpdatedAt: updatedAt, nativeArchived: false, historyLoaded: false }
      this.catalogueDirty = true
      updates.push(() => { workspace.state.groups.push(group); workspace.state.sessions[workspace.sessionKey(groupId, 'codex')] = entry.id })
    }
    if (this.catalogueDirty) { this.save(); this.catalogueDirty = false }
    if (updates.length) workspace.conversations.commit(() => { for (const update of updates) update() })
    return updates.length
  }

  observe(groupId) { if (this.links[groupId]?.source === 'relay') this.observed.set(groupId, Date.now() + 45000) }
  observedGroups() {
    for (const [id, until] of this.observed) if (until < Date.now()) this.observed.delete(id)
    return [...this.observed.keys()]
  }
  needsCatchup(groupId) { return this.liveTails.get(groupId)?.more === true }

  async readLive(groupId, link) {
    const tail = await this.readHistory(link, 'tail', { file: link.nativeFile, threadId: link.threadId, cursor: this.liveTails.get(groupId) })
    this.liveTails.set(groupId, tail)
    let thread = this.recentHistory.get(groupId)
    if (!thread) {
      // Recent public events are enough to display a live conversation. Native
      // history pagination is deferred until the user requests older content.
      thread = tail.turns.length && path.isAbsolute(tail.cwd || '')
        ? { id: link.threadId, cwd: tail.cwd, turns: [], partial: true, nextCursor: LIVE_EARLIER }
        : await this.read(link, link.threadId)
      this.recentHistory.set(groupId, thread)
    }
    // The native reader's in-memory turn cache belongs to another process.
    // Public append events are authoritative for any turn they cover.
    const ids = new Set(tail.turns.map(turn => turn.id))
    const replacedMessageIds = thread.turns.filter(turn => ids.has(turn.id)).flatMap(turn => turn.items.map(item => `cdx-${hash(`${thread.id}:${turn.id}:${item.id}`).slice(0, 48)}`))
    const turns = tail.turns.map(turn => {
      const original = thread.turns.find(t => t.id === turn.id)
      if (!original || turn.items.some(i => i.type === 'userMessage')) return turn
      return { ...turn, items: [...original.items.filter(i => i.type === 'userMessage'), ...turn.items] }
    })
    const merged = { ...thread, cwd: tail.cwd || thread.cwd, replacedMessageIds, turns: [...thread.turns.filter(turn => !ids.has(turn.id)), ...turns] }
    // Bound memory to conversations that have actually been viewed recently.
    if (this.recentHistory.size > 8) for (const id of this.recentHistory.keys()) {
      if (this.recentHistory.size <= 8) break
      if (id !== groupId && !this.running.has(id)) { this.recentHistory.delete(id); this.liveTails.delete(id) }
    }
    return merged
  }

  async list() {
    const results = await Promise.allSettled((await this.runtimes()).map(async runtime => {
      const rows = []
      let cursor = null
      do {
        const result = runtime.paginated ? await this.readHistory(runtime, 'list', { cursor })
          : await this.request(runtime, 'thread/list', { limit: 100, cursor,
            sourceKinds: ['cli', 'vscode', 'exec', 'appServer'], modelProviders: [] })
        rows.push(...(result.data || []))
        cursor = result.nextCursor
      } while (cursor && rows.length < 500)
      return rows.filter(thread => THREAD_ID.test(thread.id) && path.isAbsolute(thread.cwd || ''))
        .map(thread => ({ id: thread.id, runtimeId: this.runtimeId(runtime),
          name: String(thread.name || thread.preview || 'Codex').slice(0, 160),
          workdir: thread.cwd, profile: path.basename(runtime.home), source: runtime.source || 'account', updatedAt: thread.updatedAt }))
    }))
    if (!results.some(result => result.status === 'fulfilled')) throw failure('UNAVAILABLE')
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async link(runtimeId, threadId) {
    if (!THREAD_ID.test(threadId) || !/^[a-f0-9]{24}$/.test(runtimeId)) throw failure('INVALID')
    if (this.mutating) throw failure('BUSY')
    this.mutating = true
    let group
    try {
      const runtime = (await this.runtimes()).find(item => this.runtimeId(item) === runtimeId)
      if (!runtime) throw failure('UNAVAILABLE')
      const workspace = this.workspace()
      const existing = Object.entries(this.links).find(([id, link]) => link.home === runtime.home
        && link.threadId === threadId && workspace.state.groups.some(item => item.id === id))
      if (existing) return { groupId: existing[0] }
      if (await this.writerBusy(runtime, threadId)) throw failure('BUSY')
      const thread = await this.read(runtime, threadId)
      if (busyThread(thread)) throw failure('BUSY')
      if (!path.isAbsolute(thread.cwd || '') || !fs.existsSync(thread.cwd)) throw failure('DIRECTORY')
      group = workspace.createGroup({ conversationType: 'direct', directAgentKind: 'codex',
        name: String(thread.name || thread.preview || 'Codex').slice(0, 60),
        workdir: thread.cwd, allowWrite: false })
      this.links[group.id] = { ...runtime, threadId, localTurns: {} }
      this.save()
      workspace.conversations.commit(() => { group.codexDesktopThreadId = threadId })
      this.applyHistory(group.id, thread)
      if (thread.partial) this.pages.set(group.id, { cursor: thread.nextCursor })
      return { groupId: group.id }
    } catch (error) {
      if (group) {
        delete this.links[group.id]
        try { this.save() } catch { /* an orphaned private binding cannot run without its group */ }
        this.workspace().deleteGroup(group.id)
      }
      throw error
    } finally { this.mutating = false }
  }

  applyHistory(groupId, thread) {
    const workspace = this.workspace()
    if (workspace.isGroupBusy(groupId) || this.running.has(groupId)) throw failure('BUSY')
    const group = workspace.state.groups.find(item => item.id === groupId)
    if (!group || group.conversationType !== 'direct' || group.directAgentKind !== 'codex') throw failure('INVALID')
    const link = this.links[groupId]
    const moved = !equivalentPath(group.workdir, thread.cwd)
    if (moved && (!link.autoDiscovered || !equivalentPath(group.workdir, link.nativeCwd))) throw failure('DIRECTORY')
    if (moved) { link.nativeCwd = thread.cwd; this.save() }
    const covered = (thread.turns || []).map(turn => turn.id)
    const priorIds = covered.flatMap(id => link.importedRows?.[id] || [])
    const messages = historyMessages({ ...thread, replacedMessageIds: [...(thread.replacedMessageIds || []), ...priorIds] }, groupId, workspace.state.messages, link.localTurns)
    const old = workspace.state.messages.filter(message => message.groupId === groupId)
    const sessionKey = workspace.sessionKey(groupId, 'codex')
    if (!moved && JSON.stringify(old) === JSON.stringify(messages) && workspace.state.sessions[sessionKey] === link.threadId) return
    workspace.conversations.commit(state => {
      if (moved) group.workdir = thread.cwd
      state.messages = state.messages.filter(message => message.groupId !== groupId).concat(messages)
      state.sessions[sessionKey] = link.threadId
      if (!state.sessionMeta[sessionKey]) {
        state.sessionMeta[sessionKey] = {
          turns: thread.turns.length,
          estimatedChars: messages.reduce((total, message) => total + message.content.length, 0),
          transport: 'legacy', sessionScope: 'conversation',
          originTaskId: messages.find(message => message.role === 'user')?.id || groupId,
          inheritedTaskIds: [], provenanceCompleteness: 'partial',
          lastDeliveredMessageId: messages.at(-1)?.id || '',
        }
      }
      group.updatedAt = link.nativeUpdatedAt || new Date().toISOString()
    })
    if (link.source === 'relay') {
      const rows = { ...link.importedRows }
      for (const turn of thread.turns || []) rows[turn.id] = historyMessages({ id: thread.id, createdAt: thread.createdAt, turns: [turn] }, groupId).map(row => row.id)
      link.importedRows = Object.fromEntries(Object.entries(rows).slice(-100))
    }
  }

  refresh(groupId) {
    this.observe(groupId)
    if (this.refreshing.has(groupId)) return this.refreshing.get(groupId)
    const task = this.refreshHistory(groupId).finally(() => this.refreshing.delete(groupId))
    this.refreshing.set(groupId, task)
    return task
  }

  async refreshHistory(groupId) {
    const link = this.links[groupId]
    if (!link) {
      if (this.linked(groupId)) throw failure('UNAVAILABLE')
      return this.status(groupId)
    }
    if (this.running.has(groupId) || this.workspace().isGroupBusy(groupId)) return { ...this.status(groupId), running: true }
    const fingerprint = link.nativeFingerprint
    const liveRead = link.source === 'relay' && link.paginated
    // File reads do not acquire the writer lock. The public task events supply
    // display state; sending still checks the real native lock in run().
    const busy = liveRead && link.nativeFile ? false : await this.writerBusy(link, link.threadId)
    if (busy && !liveRead) return { ...this.status(groupId), running: true }
    const thread = liveRead && link.nativeFile ? await this.readLive(groupId, link) : await this.read(link, link.threadId)
    if (this.running.has(groupId) || this.workspace().isGroupBusy(groupId)) return { ...this.status(groupId), running: true }
    // Do not import a partially streamed turn into the ordinary message list.
    if (busyThread(thread) && !liveRead) return { ...this.status(groupId), running: true }
    const wasExternal = this.externalRunning.has(groupId)
    const liveTurns = this.liveTails.get(groupId)?.turns
    const active = liveTurns?.length ? liveTurns.at(-1).status === 'inProgress' : busy || busyThread(thread)
    if (liveRead && active) this.externalRunning.add(groupId)
    else this.externalRunning.delete(groupId)
    this.recoverPending(link, thread)
    this.applyHistory(groupId, thread)
    if (wasExternal !== this.externalRunning.has(groupId)) this.workspace().emitChanged?.()
    if (liveRead && (!link.historyLoaded || link.importedFingerprint !== link.nativeFingerprint)) {
      link.historyLoaded = true; link.importedFingerprint = fingerprint; this.save()
    }
    if (thread.partial && !this.pages.has(groupId)) this.pages.set(groupId, { cursor: thread.nextCursor })
    return this.status(groupId)
  }

  async earlier(groupId) {
    const link = this.links[groupId]
    const cursor = this.pages.get(groupId)?.cursor
    if (!link || !cursor) return this.status(groupId)
    if (this.running.has(groupId) || this.workspace().isGroupBusy(groupId) || await this.writerBusy(link, link.threadId)) throw failure('BUSY')
    let thread = await this.read(link, link.threadId, cursor === LIVE_EARLIER ? null : cursor)
    if (cursor === LIVE_EARLIER) {
      const covered = new Set(this.liveTails.get(groupId)?.turns.map(turn => turn.id) || [])
      for (let page = 0; page < 3; page++) {
        thread = { ...thread, turns: thread.turns.filter(turn => !covered.has(turn.id)) }
        if (thread.turns.length || !thread.nextCursor) break
        thread = await this.read(link, link.threadId, thread.nextCursor)
      }
    }
    if (this.running.has(groupId) || this.workspace().isGroupBusy(groupId)) throw failure('BUSY')
    // Older pages precede the currently loaded native rows.
    const workspace = this.workspace()
    const current = workspace.state.messages.filter(m => m.groupId === groupId)
    const older = historyMessages({ ...thread, partial: false }, groupId, [], link.localTurns)
    const ids = new Set(current.map(m => m.id))
    workspace.conversations.commit(state => {
      state.messages = state.messages.filter(m => m.groupId !== groupId).concat(older.filter(m => !ids.has(m.id)), current)
    })
    this.pages.set(groupId, { cursor: thread.nextCursor })
    return this.status(groupId)
  }

  recoverPending(link, thread) {
    if (!link.pending) return
    const previousIds = new Set(link.pending.turnIds)
    const added = thread.turns.filter(turn => !previousIds.has(turn.id))
    if (added.length === 1) link.localTurns[added[0].id] = link.pending.userId
    // An ambiguous history must be reviewed instead of duplicating composed prompts.
    if (added.length > 1) throw failure('INVALID')
    delete link.pending
    this.save()
  }

  async run(agent, prompt, workdir, options, runner) {
    const groupId = options.modelGroupId
    const link = this.links[groupId]
    if (!link) throw failure('UNAVAILABLE')
    if (this.running.has(groupId)) throw failure('BUSY')
    this.running.add(groupId)
    let before, user
    try {
      if (await this.writerBusy(link, link.threadId)) throw failure('BUSY')
      before = link.nativeFile ? await this.readLive(groupId, link) : await this.read(link, link.threadId)
      if (busyThread(before)) throw failure('BUSY')
      if (!equivalentPath(workdir, before.cwd)) throw failure('DIRECTORY')
      this.recoverPending(link, before)
      user = this.workspace().state.messages.filter(message => message.groupId === groupId && message.role === 'user').at(-1)
      if (!user) throw failure('INVALID')
      link.pending = { userId: user.id, turnIds: before.turns.map(turn => turn.id) }
      this.save()
      const env = { ...process.env, CODEX_HOME: link.home }
      delete env.CODEX_THREAD_ID
      const resolved = this.resolveEnvironment ? await this.resolveEnvironment(link) : env
      return await runner({ ...agent, executable: link.executable, ...(link.paginated ? { appServerAvailable: true } : {}) }, prompt, workdir, {
        ...options, env: resolved, sessionRef: link.threadId, codexSqliteHome: link.paginated ? link.runtimeSqliteHome || link.sqliteHome : undefined,
        codexCredentialKey: link.credentialKey || '', codexSharedThread: true, codexPaginatedHistory: link.paginated === true,
        onSessionInvalidated: () => { throw failure('UNAVAILABLE') },
        onSessionRef: (ref, meta) => {
          if (ref !== link.threadId) throw failure('INVALID')
          return options.onSessionRef?.(ref, meta)
        },
      })
    } finally {
      try {
        if (before && user) {
          const after = link.nativeFile ? await this.readLive(groupId, link) : await this.read(link, link.threadId)
          this.recoverPending(link, after)
        }
      } catch {
        // Keep the durable pending mapping for recovery on the next refresh.
      } finally { this.running.delete(groupId); this.recentHistory.delete(groupId); this.liveTails.delete(groupId) }
    }
  }
}

module.exports = { CodexDesktopSessions, nativeRequest, nativeWriterBusy, discoverRuntimes, historyMessages, busyThread }
