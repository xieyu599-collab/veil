const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')
const { createHarnessOutboundPayload } = require('../collaboration/outbound-payload.cjs')
const { releaseIdleAcpSession } = require('./cli/cli-acp-runner.cjs')
const { harnessTimeline } = require('./harness-timeline.cjs')
const { validTurn, MAX_REPORT_LENGTH } = require('../shell/harness-report-copy.cjs')
const { MODEL_ID } = require('./native-model-catalog.cjs')
const { providerModelId } = require('./cli/acp-config-models.cjs')

const SESSION_ID = /^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const BASE = 'http://127.0.0.1:18123'
const fail = code => new Error(`LOCAL_HARNESS_${code}`)
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 40)
const modelId = selection => selection && typeof selection.provider === 'string' && typeof selection.model === 'string'
  ? providerModelId(JSON.stringify([selection.provider, selection.model])) : ''
const modelName = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : ''

function harnessModels(catalog) {
  const models = [], routes = new Map()
  for (const provider of (Array.isArray(catalog?.groups) ? catalog.groups : []).slice(0, 200)) {
    for (const model of (Array.isArray(provider?.models) ? provider.models : []).slice(0, 2000)) {
      const selection = { provider: provider.id, model: model?.id }, id = modelId(selection)
      if (!MODEL_ID.test(id) || routes.has(id) || models.length >= 2000) continue
      const efforts = [...new Set((Array.isArray(model.reasoning?.efforts) ? model.reasoning.efforts : [])
        .map(row => row?.id).filter(value => typeof value === 'string' && /^[a-z]{1,12}$/.test(value)))]
      routes.set(id, selection)
      models.push({ id, name: `${modelName(provider.name) || provider.id} · ${modelName(model.name) || model.id}`,
        efforts, defaultEffort: efforts.includes(model.reasoning?.defaultEffort) ? model.reasoning.defaultEffort : '',
        default: id === modelId(catalog.default) })
    }
  }
  return { models, routes, nativeModel: modelId(catalog?.default),
    nativeEffort: /^[a-z]{1,12}$/.test(catalog?.default?.reasoningEffort || '') ? catalog.default.reasoningEffort : '' }
}
const textParts = content => typeof content === 'string' ? content : (Array.isArray(content)
  ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : '')
const userTextParts = content => textParts(Array.isArray(content) ? content.filter((part, index) => index === 0
  || !(part?.type === 'text' && ((part.text?.startsWith('[co-worker shared SSH resources]\n') && part.text.endsWith('[/co-worker shared SSH resources]'))
    || (part.text?.startsWith('[veil attachment references]\n') && part.text.endsWith('[/veil attachment references]'))))) : content)

function homeFromCommandLine(commandLine) {
  // Match one Windows argument, not the Node executable plus the following argument.
  const args = String(commandLine || '').match(/"[^"]*"|[^\s"]+/g) || []
  for (const argument of args) {
    const value = argument.replace(/^"|"$/g, '')
    const suffix = /[\\/]node_modules[\\/]@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js$/i
    if (/^[A-Z]:[\\/]/i.test(value) && suffix.test(value)) return path.win32.normalize(value.replace(suffix, ''))
  }
  throw fail('UNAVAILABLE')
}

async function discoverHome() {
  if (process.env.DSH_HOME) return path.dirname(process.env.DSH_HOME)
  if (process.platform !== 'win32') throw fail('UNAVAILABLE')
  const script = '$p = Get-NetTCPConnection -LocalPort 18123 -State Listen -ErrorAction Stop | Select-Object -First 1; (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.OwningProcess)").CommandLine'
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30000, maxBuffer: 16384 })
  return homeFromCommandLine(stdout)
}

class HarnessWebSessions {
  constructor(options) {
    this.workspace = options.getWorkspace
    this.storagePath = options.storagePath
    this.fetch = options.fetch || globalThis.fetch
    this.onSyncError = options.onSyncError || (() => {})
    this.discoverHome = options.discoverHome || discoverHome
    this.readWorkspaceIndex = options.readWorkspaceIndex || (() => {
      if (!this.nativeHome) return null
      const dataHome = process.env.DSH_HOME && path.isAbsolute(process.env.DSH_HOME) ? process.env.DSH_HOME : path.join(this.nativeHome, 'data')
      const filename = path.join(dataHome, 'storages', 'workspace.json')
      const stat = fs.statSync(filename)
      if (stat.size > 2 * 1024 * 1024) throw fail('LIMIT')
      const index = JSON.parse(fs.readFileSync(filename, 'utf8'))
      if (index.unit?.name !== 'workspace' || index.unit?.version !== 2 || !Array.isArray(index.global?.workspaceIds)) throw fail('INVALID')
      return index
    })
    this.releaseSession = options.releaseSession || (sessionId => releaseIdleAcpSession('deepseek-harness', sessionId))
    this.cookie = ''
    this.authenticating = null
    this.links = {}
    this.removedSessions = new Set()
    this.running = new Set()
    this.syncedCursors = new Map()
    this.titleCache = new Map()
    this.pendingTitles = new Map()
    this.linking = false
    this.preparingGroups = new Map()
    this.modelCatalogCache = null
    this.modelCatalogPending = null
    try {
      const saved = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      this.removedSessions = new Set((Array.isArray(saved.removedSessions) ? saved.removedSessions : []).filter(id => typeof id === 'string' && SESSION_ID.test(id)))
      for (const [id, link] of Object.entries(saved.links || {})) {
        if (link && SESSION_ID.test(link.sessionId) && path.isAbsolute(link.workdir || '')
            && link.localTurns && typeof link.localTurns === 'object' && !Array.isArray(link.localTurns)) this.links[id] = link
      }
    } catch {}
  }
  save() { atomicWritePrivateFile(this.storagePath, JSON.stringify({ version: 1, links: this.links, removedSessions: [...this.removedSessions] })) }
  async setRemoved(runtimeId, sessionId, removed) {
    if (runtimeId !== 'local-harness' || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || typeof removed !== 'boolean') throw fail('INVALID')
    const row = (await this.list({ includeTitles: false })).find(row => row.id === sessionId)
    if (!row) throw fail('INVALID')
    if (removed && (row.running || Object.entries(this.links).some(([id, link]) => link.sessionId === sessionId
        && (this.running.has(id) || this.workspace()?.isGroupBusy?.(id))))) throw fail('BUSY')
    const before = this.removedSessions.has(sessionId)
    if (removed) this.removedSessions.add(sessionId)
    else this.removedSessions.delete(sessionId)
    try { this.save() } catch (error) {
      if (before) this.removedSessions.add(sessionId)
      else this.removedSessions.delete(sessionId)
      throw error
    }
    return { removed }
  }
  linked(id) { return Boolean(this.links[id] || this.workspace()?.state.groups.find(row => row.id === id)?.harnessSessionId) }
  syncNativeHistory() {
    if (this.nativeSync) return this.nativeSync
    this.nativeSync = this.synchronizeNativeHistory().catch(error => {
      this.reportSyncError(error)
      throw error
    }).finally(() => { this.nativeSync = null })
    return this.nativeSync
  }
  async synchronizeNativeHistory() {
    const workspace = this.workspace()
    if (!workspace || this.linking) return
    this.linking = true
    try {
      const rows = await this.list({ includeTitles: false })
      const eligible = row => row.nativeWorkspace || (!row.archived && !row.removed && !row.blank
        && Object.entries(this.links).some(([id, link]) => link.sessionId === row.id && workspace.state.groups.some(group => group.id === id)))
      const counts = { eligible: rows.filter(eligible).length,
        mirrored: 0, running: 0, skippedMissingLocal: 0, deferred: 0, failures: 0 }
      for (const row of rows) {
        if (!eligible(row)) continue
        if (row.running) { counts.running++; continue }
        const matches = Object.entries(this.links).filter(([, link]) => link.sessionId === row.id)
        const existing = matches.find(([id]) => workspace.state.groups.some(group => group.id === id)) || matches[0]
        try {
          if (existing) {
            // A deleted local mirror must not reappear on the next timer tick.
            if (!workspace.state.groups.some(group => group.id === existing[0])) { counts.skippedMissingLocal++; continue }
            const result = await this.refresh(existing[0], row)
            if (result.running) counts.deferred++
            else counts.mirrored++
            continue
          }
          if (!fs.existsSync(row.workdir)) { counts.deferred++; continue }
          // Read-only mirroring must never release an ACP owner or start a turn.
          const history = await this.read(row.id)
          if (!history.records.some(({ event }) => event?.type === 'user/message'
            && event.surfaceOp && event.data?.role === 'user' && event.data?.source?.kind === 'user')) { counts.deferred++; continue }
          const current = (await this.list({ includeTitles: false })).find(item => item.id === row.id)
          if (!current?.nativeWorkspace || current.running || path.resolve(current.workdir) !== path.resolve(row.workdir)) { counts.deferred++; continue }
          const projection = await this.rpc('projections', { sessionId: row.id })
          if (projection?.asOfSeq !== history.cursor || this.workspace() !== workspace) { counts.deferred++; continue }
          this.importHistory(workspace, row, history)
          counts.mirrored++
        } catch (error) { counts.failures++; this.reportSyncError(error) /* Retry without blocking other histories. */ }
      }
      return counts
    } finally { this.linking = false }
  }
  reportSyncError(error) {
    try { this.onSyncError(error) } catch { /* Diagnostics must not break synchronization. */ }
  }
  async authenticate() {
    if (this.cookie) return
    if (this.authenticating) return this.authenticating
    this.authenticating = (async () => {
      const home = await this.discoverHome()
      this.nativeHome = home
      for (const name of ['web-current.log', 'web-start.log', 'web-current-errors.log', 'web-errors.log']) {
        let log
        try {
          const file = path.join(home, name)
          if (fs.statSync(file).size > 8 * 1024 * 1024) continue
          log = fs.readFileSync(file, 'utf8')
        } catch { continue }
        const matches = [...log.matchAll(/https?:\/\/127\.0\.0\.1:18123\/[^\s\u001b]*[?&]token=([A-Za-z0-9_-]+)/g)].reverse()
        for (const match of matches.slice(0, 4)) {
          const response = await this.fetch(`${BASE}/connect?token=${encodeURIComponent(match[1])}&interactions=none`, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
          if (response.status !== 302) continue
          const cookies = response.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ')
          if (cookies) {
            this.cookie = cookies
            return
          }
        }
      }
      throw fail('AUTH')
    })().catch(error => { throw /^LOCAL_HARNESS_/.test(error.message) ? error : fail('UNAVAILABLE') })
    try { await this.authenticating } finally { this.authenticating = null }
  }
  async rpc(method, request, { beforeSend, onDispatch, signal, authRetried = false } = {}) {
    if (method === 'permissions' && (!['read-only', 'workspace-write', 'danger-full-access'].includes(request?.mode)
        || !SESSION_ID.test(request?.sessionId || ''))) throw fail('INVALID')
    await this.authenticate()
    const remoteMethod = method === 'permissions' ? 'commands/execute' : `session/${method}`
    const args = method === 'permissions'
      ? { agentId: request.sessionId, line: `/permission ${request.mode}`, submittedAttachments: [] }
      : method === 'list' ? { _request: request } : method === 'modelCatalog' ? {} : { request }
    const message = { type: 'client-request', rpcId: randomUUID(), method: remoteMethod, payload: { args } }
    await beforeSend?.(message)
    if (signal?.aborted) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
    let response
    try {
      onDispatch?.()
      response = await this.fetch(`${BASE}/api/${remoteMethod}`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', cookie: this.cookie }, body: JSON.stringify(message),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) })
      if (response.status === 401) {
        this.cookie = ''
        // A restarted local server invalidates its old cookie. Only reads are
        // safe to retry; never replay prompts, permissions or other mutations.
        if (!authRetried && ['list', 'page', 'projections', 'modelCatalog'].includes(method)) {
          return this.rpc(method, request, { beforeSend, onDispatch, signal, authRetried: true })
        }
        const error = fail('AUTH')
        // This response explicitly rejects the request. Release a pending send
        // without replaying it; lost acknowledgements still retain pending.
        error.harnessRejected = method === 'prompt'
        throw error
      }
      if (!response.ok || Number(response.headers.get('content-length')) > 8 * 1024 * 1024) throw fail('UNAVAILABLE')
      const reader = response.body.getReader()
      const chunks = []
      let bytes = 0
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.length
        if (bytes > 8 * 1024 * 1024) {
          await reader.cancel()
          throw fail('LIMIT')
        }
        chunks.push(Buffer.from(chunk.value))
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (data.rpcId !== message.rpcId) throw fail('UNAVAILABLE')
      if (data.result?.ok !== true) {
        const error = fail('UNAVAILABLE')
        error.harnessRejected = method === 'prompt' && data.result?.ok === false
        throw error
      }
      return data.result.value
    } catch (error) {
      if (signal?.aborted) {
        const stopped = new Error('LOCAL_AGENT_EXECUTION_STOPPED')
        if (error.harnessRejected) stopped.harnessRejected = true
        throw stopped
      }
      throw /^LOCAL_HARNESS_/.test(error.message) ? error : fail('UNAVAILABLE')
    }
  }
  async browserCookie() {
    await this.authenticate()
    for (const name of ['web-current.log', 'web-start.log', 'web-current-errors.log', 'web-errors.log']) {
      let log
      try { const file = path.join(this.nativeHome, name); if (fs.statSync(file).size > 8 * 1024 * 1024) continue; log = fs.readFileSync(file, 'utf8') } catch { continue }
      for (const match of [...log.matchAll(/https?:\/\/127\.0\.0\.1:18123\/[^\s\u001b]*[?&]token=([A-Za-z0-9_-]+)/g)].reverse().slice(0, 4)) {
        const response = await this.fetch(`${BASE}/?token=${encodeURIComponent(match[1])}`, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
        if (response.status === 303) {
          const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
          if (cookie) return cookie
        }
      }
    }
    throw fail('AUTH')
  }
  async list({ includeTitles = true } = {}) {
    const result = await this.rpc('list', {})
    const rows = (result?.items || []).filter(row => SESSION_ID.test(row.sessionId) && !row.parentSessionId && path.isAbsolute(row.cwd || ''))
    let index
    try { index = await this.readWorkspaceIndex() } catch { /* A missing registry falls back to ungrouped sessions. */ }
    const memberships = new Map()
    const archived = new Set(Array.isArray(index?.global?.archivedSessionIds) ? index.global.archivedSessionIds : [])
    const pinned = new Set(Array.isArray(index?.global?.pinnedSessionIds) ? index.global.pinnedSessionIds : [])
    for (const [workspaceOrder, id] of (index?.global?.workspaceIds || []).entries()) {
      const workspace = index.tables?.workspaces?.[id]
      if (!workspace || !path.isAbsolute(workspace.path || '') || !Array.isArray(workspace.sessionIds)) continue
      for (const [sessionOrder, sessionId] of workspace.sessionIds.entries()) {
        if (SESSION_ID.test(sessionId) && !memberships.has(sessionId)) memberships.set(sessionId, {
          workspaceId: id, workspaceName: typeof workspace.title === 'string' ? workspace.title.slice(0, 160) : '', workspaceOrder, sessionOrder,
        })
      }
    }
    const titles = new Array(rows.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
      while (next < rows.length) {
        const index = next++
        titles[index] = includeTitles ? await this.sessionTitle(rows[index])
          : (typeof rows[index].projections?.values?.title === 'string' ? rows[index].projections.values.title.trim().slice(0, 160) : '')
      }
    }))
    return rows.map((row, index) => ({
        id: row.sessionId, runtimeId: 'local-harness',
        name: titles[index],
        workdir: row.cwd, profile: 'Harness', updatedAt: row.updatedAt, running: row.running === true,
        ...(memberships.get(row.sessionId) || {}),
        archived: archived.has(row.sessionId), pinned: pinned.has(row.sessionId), blank: row.blank === true,
        removed: this.removedSessions.has(row.sessionId),
        nativeWorkspace: memberships.has(row.sessionId) && !archived.has(row.sessionId) && row.blank !== true && !this.removedSessions.has(row.sessionId),
      }))
  }
  async sessionTitle(row) {
    const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, 160) : ''
    const nativeTitle = value => {
      const title = clean(value)
      return /^Earlier conversation in this chat(?:\s*\(reference only\))?[:.]?$/iu.test(title) ? '' : title
    }
    const embedded = nativeTitle(row.projections?.values?.title)
    if (embedded) return embedded
    const key = JSON.stringify([row.sessionId, row.updatedAt ?? null])
    const cached = this.titleCache.get(row.sessionId)
    if (cached?.key === key && cached.expiresAt > Date.now()) return cached.title
    if (this.pendingTitles.has(key)) return this.pendingTitles.get(key)
    const lookup = (async () => {
      let title = '', failed = false
      try {
        const projection = await this.rpc('projections', { sessionId: row.sessionId })
        title = nativeTitle(projection?.values?.title)
        if (!title && projection?.kind === 'sequenced' && Number.isSafeInteger(projection.asOfSeq) && projection.asOfSeq >= 0) {
          // Read the beginning of the session, not its entire (potentially large) history.
          const page = await this.rpc('page', { address: { kind: 'session', sessionId: row.sessionId }, throughSeq: Math.min(projection.asOfSeq, 128), maxMessages: 200 })
          const events = (Array.isArray(page?.records) ? page.records : []).map(record => record.event)
            .filter(event => event?.type === 'user/message' && event.data?.role === 'user' && event.data?.source?.kind === 'user')
            .sort((a, b) => a.seq - b.seq)
          for (const event of events) {
            let text = userTextParts(event.data.content)
            // Older co-worker turns include context around the actual user request.
            const request = text.match(/(?:^|\n)Current request:\s*\n([\s\S]*?)(?=\nVeil conversation notes:|$)/)
            if (request) text = request[1]
            title = clean(text)
            if (title) break
          }
        }
      } catch (error) {
        if (error.message === 'LOCAL_HARNESS_AUTH') throw error
        failed = true // A single unreadable session must not hide the rest of the list.
      }
      if (this.titleCache.size >= 1000) this.titleCache.delete(this.titleCache.keys().next().value)
      this.titleCache.set(row.sessionId, { key, title, expiresAt: Date.now() + (failed ? 5000 : 60000) })
      return title
    })()
    this.pendingTitles.set(key, lookup)
    try { return await lookup } finally { this.pendingTitles.delete(key) }
  }
  async read(id, afterSeq) {
    const projection = await this.rpc('projections', { sessionId: id })
    if (projection?.kind !== 'sequenced' || !Number.isSafeInteger(projection.asOfSeq)) throw fail('UNAVAILABLE')
    if (afterSeq !== undefined && projection.asOfSeq < afterSeq) throw fail('INVALID')
    if (projection.asOfSeq === afterSeq) return { cursor: afterSeq, records: [] }
    const records = []; let beforeSeq
    do {
      const page = await this.rpc('page', { address: { kind: 'session', sessionId: id }, throughSeq: projection.asOfSeq, maxMessages: 100, ...(beforeSeq === undefined ? {} : { beforeSeq }) })
      if (!Array.isArray(page.records)) throw fail('UNAVAILABLE')
      records.unshift(...page.records)
      if (afterSeq !== undefined && page.records[0]?.event?.seq <= afterSeq) break
      if (!page.hasMore) break
      const next = page.records[0]?.event?.seq
      if (!Number.isSafeInteger(next) || next === beforeSeq || records.length > 10000) throw fail('LIMIT')
      beforeSeq = next
    } while (true)
    return { cursor: projection.asOfSeq, records: afterSeq === undefined ? records : records.filter(record => record.event?.seq > afterSeq) }
  }
  async readCopyableTurn(target) {
    if (!validTurn(target)) throw fail('INVALID')
    const projection = await this.rpc('projections', { sessionId: target.sessionId })
    if (projection?.kind !== 'sequenced' || !Number.isSafeInteger(projection.asOfSeq) || projection.asOfSeq < 0) throw fail('UNAVAILABLE')
    let beforeSeq, complete = false
    const messages = new Map()
    // User initiated only, bounded and non-activating. Stop at the selected
    // Turn's start instead of loading an entire long-running conversation.
    for (let pageIndex = 0; pageIndex < 32; pageIndex++) {
      const page = await this.rpc('page', { address: { kind: 'session', sessionId: target.sessionId },
        throughSeq: projection.asOfSeq, maxMessages: 100, ...(beforeSeq === undefined ? {} : { beforeSeq }) })
      if (!Array.isArray(page?.records)) throw fail('UNAVAILABLE')
      for (const { event } of page.records) {
        if (event?.surfaceOp && event.surfaceOp !== 'append') throw fail('UNAVAILABLE')
        if (event?.data?.turn !== target.turn) continue
        if (event.type === 'turn/end') complete = true
        if (event.type === 'assistant/message') {
          // Surface replacements require the native renderer's projection.
          // Refuse rather than export superseded/retracted text as current.
          if (!Number.isSafeInteger(event.seq) || !Number.isSafeInteger(event.data.step) || event.data.step < 0) throw fail('UNAVAILABLE')
          const content = event.data.message?.content
          const text = typeof content === 'string' ? content : (Array.isArray(content)
            ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('') : '')
          messages.set(event.seq, { step: event.data.step, seq: event.seq, text })
        }
      }
      if (page.records.some(({ event }) => event?.type === 'turn/start' && event.data?.turn === target.turn)) {
        if (!complete) throw fail('BUSY')
        // Retries within a step supersede earlier assistant messages.
        const steps = new Map()
        for (const row of [...messages.values()].sort((a, b) => a.seq - b.seq)) steps.set(row.step, row)
        const replies = [...steps.values()].sort((a, b) => a.seq - b.seq).map(row => row.text).filter(text => text.trim())
        if (!replies.length || replies.reduce((size, text) => size + text.length + 2, 0) > MAX_REPORT_LENGTH) throw fail('LIMIT')
        return replies
      }
      if (!page.hasMore) throw fail('UNAVAILABLE')
      const next = page.records[0]?.event?.seq
      if (!Number.isSafeInteger(next) || next < 0 || (beforeSeq !== undefined && next >= beforeSeq)) throw fail('LIMIT')
      beforeSeq = next
    }
    throw fail('LIMIT')
  }
  group(id) {
    const group = this.workspace().state.groups.find(row => row.id === id)
    if (!group || group.conversationType !== 'direct' || group.directAgentKind !== 'deepseek-harness') throw fail('INVALID')
    return group
  }
  ensureGroupSession(id, { signal } = {}) {
    if (this.links[id]) return Promise.resolve(this.links[id].sessionId)
    if (this.preparingGroups.has(id)) return this.preparingGroups.get(id)
    const pending = this.prepareGroupSession(id, signal).finally(() => { this.preparingGroups.delete(id) })
    this.preparingGroups.set(id, pending)
    return pending
  }
  async prepareGroupSession(id, signal) {
    const workspace = this.workspace(), group = this.group(id), workdir = group.workdir
    if (typeof workdir !== 'string' || !path.isAbsolute(workdir)) throw fail('INVALID')
    if (signal?.aborted) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
    let sessionId = group.harnessSessionId
    if (sessionId) {
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw fail('INVALID')
      const row = (await this.list({ includeTitles: false })).find(row => row.id === sessionId)
      if (!row || path.resolve(row.workdir) !== path.resolve(workdir)) throw fail('INVALID')
      if (row.running) throw fail('BUSY')
    } else {
      sessionId = (await this.rpc('create', { cwd: workdir }, { signal }))?.sessionId
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw fail('INVALID')
    }
    if (signal?.aborted) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
    const current = this.group(id)
    if (this.workspace() !== workspace || path.resolve(current.workdir) !== path.resolve(workdir)
        || (current.harnessSessionId && current.harnessSessionId !== sessionId)) throw fail('INVALID')
    if (this.links[id]) return this.links[id].sessionId
    const link = { sessionId, workdir, localTurns: {} }
    try {
      workspace.conversations.commit(() => {
        current.harnessSessionId = sessionId
        this.links[id] = link
        this.save()
      })
    } catch (error) {
      delete this.links[id]
      try { this.save() } catch { /* Preserve the persistence failure. */ }
      throw error
    }
    return sessionId
  }
  async link(runtimeId, sessionId) {
    if (runtimeId !== 'local-harness' || !SESSION_ID.test(sessionId)) throw fail('INVALID')
    if (this.linking) throw fail('BUSY')
    this.linking = true
    try {
      const row = (await this.list()).find(row => row.id === sessionId)
      if (!row || !fs.existsSync(row.workdir)) throw fail('INVALID')
      const existing = Object.entries(this.links).find(([id, link]) => link.sessionId === sessionId && this.workspace().state.groups.some(group => group.id === id))
      if (existing) return { groupId: existing[0] }
      try { await this.releaseSession(sessionId) }
      catch { throw fail('BUSY') }
      const history = await this.read(sessionId)
      const group = this.importHistory(this.workspace(), row, history)
      return { groupId: group.id }
    } finally { this.linking = false }
  }
  importHistory(workspace, row, history) {
    const link = { sessionId: row.id, workdir: row.workdir, localTurns: {} }
    // Validate/project before creating anything visible. Initialization and the
    // complete message set then share one workspace save/change notification.
    const orphan = workspace.state.groups.find(group => group.harnessSessionId === row.id)
    if (orphan && path.resolve(orphan.workdir) !== path.resolve(row.workdir)) throw fail('INVALID')
    if (orphan && workspace.isGroupBusy(orphan.id)) throw fail('BUSY')
    const old = orphan ? workspace.state.messages.filter(message => message.groupId === orphan.id) : []
    const messages = this.historyMessages(orphan?.id || '', history.records, link, old)
    let candidate
    try {
      const initialize = (group, state) => {
        candidate = group
        if (path.resolve(group.workdir) !== path.resolve(row.workdir)) throw fail('INVALID')
        group.harnessSessionId = row.id
        this.links[group.id] = link
        state.messages = state.messages.filter(message => message.groupId !== group.id)
          .concat(messages.map(message => ({ ...message, groupId: group.id })))
        this.save()
      }
      const group = orphan ? workspace.conversations.commit(state => { initialize(orphan, state); return orphan })
        : workspace.createGroup({ conversationType: 'direct', directAgentKind: 'deepseek-harness',
          name: row.name || row.id, workdir: row.workdir, allowWrite: false }, initialize)
      this.syncedCursors.set(group.id, history.cursor)
      return group
    } catch (error) {
      if (candidate) {
        delete this.links[candidate.id]
        try { this.save() } catch { /* Preserve the original failure; no group was published. */ }
      }
      throw error
    }
  }
  applyHistory(id, records) {
    const workspace = this.workspace(), link = this.links[id]
    if (workspace.isGroupBusy(id) || this.running.has(id)) throw fail('BUSY')
    const old = workspace.state.messages.filter(row => row.groupId === id)
    const messages = this.historyMessages(id, records, link, old)
    if (JSON.stringify(old) !== JSON.stringify(messages)) workspace.conversations.commit(state => { state.messages = state.messages.filter(row => row.groupId !== id).concat(messages) })
  }
  historyMessages(id, records, link, old) {
    let nodes = []
    let replacements = new Map()
    const seen = new Set()
    for (const { event } of records) {
      if (!event) continue
      const op = event.surfaceOp
      let position = event.seq
      if (op) {
        if (!Number.isSafeInteger(event.seq) || event.seq < 0) throw fail('LIMIT')
        if (op !== 'append') {
          if (op.op !== 'replace' || !Number.isSafeInteger(op.startSeq) || !Number.isSafeInteger(op.endSeq)
              || !seen.has(op.startSeq) || !seen.has(op.endSeq)
              || op.startSeq >= event.seq || op.endSeq >= event.seq) throw fail('LIMIT')
          position = replacements.get(op.startSeq) ?? op.startSeq
          const end = replacements.get(op.endSeq) ?? op.endSeq
          if (end < position) throw fail('LIMIT')
          nodes = nodes.filter(item => item.position < position || item.position > end)
          replacements = new Map([...replacements].filter(([, value]) => value < position || value > end))
          replacements.set(event.seq, position)
        }
        if (['user/message', 'assistant/message'].includes(event.type)) nodes.push({ position, event })
      }
      seen.add(event.seq)
    }
    const surface = nodes.sort((a, b) => a.position - b.position).map(item => item.event)
    const nativeAnswers = new Map()
    let requestId
    for (const event of surface) {
      if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
        requestId = event.data.source.rpcId
        if (requestId) nativeAnswers.set(requestId, [])
      } else if (event.type === 'assistant/message' && nativeAnswers.has(requestId)) {
        const text = textParts(event.data?.message?.content)
        if (text) nativeAnswers.get(requestId).push(text)
      }
    }
    const messages = []
    const timeline = harnessTimeline(records.map(record => record.event).filter(Boolean))
    let previousAssistantSeq = -1
    const retained = new Set()
    let localTurn, preserveReply
    for (const event of surface) {
      const user = event.type === 'user/message'
      if (user && event.data?.source?.kind !== 'user') continue
      if (user) {
        previousAssistantSeq = event.seq
        const requestId = event.data?.source?.rpcId
        localTurn = Object.hasOwn(link.localTurns, requestId) ? link.localTurns[requestId] : undefined
        const canonicalAnswer = (nativeAnswers.get(requestId) || []).join('\n')
        preserveReply = old.some(row => row.role === 'agent' && row.threadRootId === localTurn && row.content === canonicalAnswer)
      }
      if (localTurn) {
        if (user) {
          for (const row of old.filter(row => row.id === localTurn || (preserveReply && row.threadRootId === localTurn))) {
            if (!retained.has(row.id)) messages.push(row)
            retained.add(row.id)
          }
        }
        if (user || preserveReply) continue
      }
      const content = user ? userTextParts(event.data?.content) : textParts(event.data?.message?.content)
      if (user && content.startsWith('[co-worker SSH query result]\n')) continue
      if (!user && content.trimStart().startsWith('<co-worker-server-query>')) continue
      if (!content.trim() || (user && event.data?.role !== 'user')) continue
      const nativeEvents = user ? [] : timeline.filter(row => row.seq > previousAssistantSeq && row.seq <= event.seq)
      if (!user) previousAssistantSeq = event.seq
      messages.push({
        id: `dsh-${digest(`${link.sessionId}:${event.seq}`)}`, groupId: id,
        role: user ? 'user' : 'agent', agentKind: user ? '' : 'deepseek-harness',
        senderName: user ? 'User' : 'DeepSeek Harness', content,
        createdAt: new Date(event.time).toISOString(),
        ...(nativeEvents.length ? { trace: { runId: `dsh-native-${digest(`${link.sessionId}:${event.seq}`)}`,
          agentRunId: `dsh-${digest(`${link.sessionId}:${event.seq}`)}`, round: 0, status: 'completed', events: nativeEvents } } : {}),
      })
    }
    const mappedUsers = new Set(Object.values(link.localTurns))
    messages.push(...old.filter(row => !row.id.startsWith('dsh-') && !retained.has(row.id)
      && !mappedUsers.has(row.id) && !mappedUsers.has(row.threadRootId)))
    return messages
  }
  async refresh(id, nativeRow = null) {
    this.group(id)
    if (!this.links[id]) return { linked: false, running: false }
    if (this.running.has(id) || this.workspace().isGroupBusy(id)) return { linked: true, running: true }
    const row = nativeRow || (await this.list({ includeTitles: false })).find(row => row.id === this.links[id].sessionId)
    if (!row || row.id !== this.links[id].sessionId || path.resolve(row.workdir) !== path.resolve(this.group(id).workdir)) throw fail('INVALID')
    if (this.group(id).name === row.id) {
      const title = await this.sessionTitle({ sessionId: row.id, updatedAt: row.updatedAt, projections: { values: { title: row.name } } })
      if (title && this.group(id).name === row.id) this.workspace().conversations.commit(() => { this.group(id).name = title })
    }
    const link = this.links[id]
    if (!link.pending) {
      const projection = await this.rpc('projections', { sessionId: row.id })
      if (projection?.kind === 'sequenced' && projection.asOfSeq === this.syncedCursors.get(id)) return { linked: true, running: row.running }
    }
    const history = await this.read(row.id)
    if (this.running.has(id) || this.workspace().isGroupBusy(id)) return { linked: true, running: true }
    if (link.pending) {
      const submitted = history.records.findIndex(record => record.event?.type === 'user/message' && record.event.data?.source?.rpcId === link.pending.requestId)
      if (submitted >= 0) {
        link.localTurns[link.pending.requestId] = link.pending.userId
        const turn = history.records.slice(0, submitted).findLast(record => record.event?.type === 'turn/start')?.event.data?.turn
        if (history.records.slice(submitted).some(record => record.event?.type === 'turn/end' && record.event.data?.turn === turn)) {
          delete link.pending
          this.save()
        }
      }
    }
    if (!row.running) {
      this.applyHistory(id, history.records)
      this.syncedCursors.set(id, history.cursor)
    }
    return { linked: true, running: row.running || Boolean(link.pending) }
  }
  async ensurePermissions(sessionId, mode, signal) {
    let projection = await this.rpc('projections', { sessionId }, { signal })
    if (projection?.values?.permissions?.currentValue !== mode) {
      try {
        const result = await this.rpc('permissions', { sessionId, mode }, { signal })
        if (result?.result?.kind !== 'success') throw fail('PERMISSION_UNAVAILABLE')
        projection = await this.rpc('projections', { sessionId }, { signal })
      } catch (error) {
        if (signal?.aborted) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
        throw fail('PERMISSION_UNAVAILABLE')
      }
    }
    if (projection?.kind !== 'sequenced' || !Number.isSafeInteger(projection.asOfSeq)
        || projection.values?.permissions?.currentValue !== mode) throw fail('PERMISSION_UNAVAILABLE')
    return projection
  }
  async modelCatalog(refresh = false) {
    if (this.modelCatalogPending) return this.modelCatalogPending
    if (!refresh && this.modelCatalogCache && Date.now() - this.modelCatalogCache.at < 300000) return this.modelCatalogCache
    this.modelCatalogPending = this.rpc('modelCatalog', {}).then(value => {
      const catalog = { ...harnessModels(value), at: Date.now() }
      if (!catalog.models.length) throw new Error('LOCAL_MODEL_UNAVAILABLE')
      this.modelCatalogCache = catalog
      return catalog
    }).finally(() => { this.modelCatalogPending = null })
    return this.modelCatalogPending
  }
  async models(id, refresh = false) {
    const group = this.group(id), link = this.links[id]
    if (!link || path.resolve(group.workdir) !== path.resolve(link.workdir)) throw fail('INVALID')
    const [catalog, projection] = await Promise.all([
      this.modelCatalog(refresh), this.rpc('projections', { sessionId: link.sessionId }),
    ])
    if (projection?.kind !== 'sequenced' || !Number.isSafeInteger(projection.asOfSeq)) throw fail('UNAVAILABLE')
    const selection = projection?.values?.modelSelection?.next || projection?.values?.modelSelection?.lastUsed
    const current = selection || { provider: '', model: '' }
    return { supported: true, nativeSession: true, models: catalog.models,
      nativeModel: selection ? modelId(current) : catalog.nativeModel,
      nativeEffort: selection ? (/^[a-z]{1,12}$/.test(current.reasoningEffort || '') ? current.reasoningEffort : '') : catalog.nativeEffort }
  }
  async ensureModel(sessionId, options, projection) {
    if (!options.model) return projection
    const catalog = await this.modelCatalog()
    const route = catalog.routes.get(options.model), model = catalog.models.find(row => row.id === options.model)
    if (!route || (options.reasoningEffort && !model.efforts.includes(options.reasoningEffort))) throw new Error('LOCAL_MODEL_UNAVAILABLE')
    const effort = options.reasoningEffort || model.defaultEffort || ''
    const matches = value => modelId(value) === options.model && (value?.reasoningEffort || '') === effort
    if (matches(projection.values?.modelSelection?.next)) return projection
    try {
      const result = await this.rpc('selectModel', { sessionId, ...route, ...(effort ? { reasoningEffort: effort } : {}) }, { signal: options.signal })
      // A host may choose an adapter default when none was requested. Validate
      // that exact accepted selection against its projection before dispatch.
      if (modelId(result?.selected) !== options.model || (effort && result.selected.reasoningEffort !== effort)
          || (result.selected.reasoningEffort && !model.efforts.includes(result.selected.reasoningEffort))) throw new Error('LOCAL_MODEL_UNAVAILABLE')
      const verified = await this.rpc('projections', { sessionId }, { signal: options.signal })
      const selected = verified?.values?.modelSelection?.next
      if (verified?.kind !== 'sequenced' || !Number.isSafeInteger(verified.asOfSeq)
          || modelId(selected) !== options.model || (selected?.reasoningEffort || '') !== (result.selected.reasoningEffort || '')) throw new Error('LOCAL_MODEL_UNAVAILABLE')
      return verified
    } catch (error) {
      if (options.signal?.aborted) throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
      throw new Error('LOCAL_MODEL_UNAVAILABLE')
    }
  }
  async run(agent, prompt, workdir, options) {
    const id = options.modelGroupId, link = this.links[id], group = this.group(id)
    if (!link) throw fail('LINK_REQUIRED')
    if (path.resolve(workdir) !== path.resolve(link.workdir)) throw fail('INVALID')
    const writeAuthorized = group.allowWrite === true
    const allowWrite = writeAuthorized && options.sandbox !== 'read-only'
    const permissionMode = allowWrite ? (options.fullAccess === true ? 'danger-full-access' : 'workspace-write') : 'read-only'
    if (options.attachments?.length) throw fail('ATTACHMENTS')
    if (this.running.has(id) || link.pending) throw fail('BUSY')
    const row = (await this.list({ includeTitles: false })).find(row => row.id === link.sessionId)
    if (!row || path.resolve(row.workdir) !== path.resolve(workdir)) throw fail('INVALID')
    if (row.running) throw fail('BUSY')
    this.running.add(id)
    const rootId = this.workspace().activeRuns?.get(id)?.threadRootId
    const users = this.workspace().state.messages.filter(row => row.groupId === id && row.role === 'user')
    const user = users.find(row => row.id === rootId) || users.at(-1)
    const requestId = randomUUID()
    let dispatched = false, completed = false, disconnected = false
    try {
      if (!user) throw fail('INVALID')
      const permissions = await this.ensurePermissions(link.sessionId, permissionMode, options.signal)
      const before = await this.ensureModel(link.sessionId, options, permissions)
      if (before.values?.permissions?.currentValue !== permissionMode) throw fail('PERMISSION_UNAVAILABLE')
      link.pending = { requestId, userId: user.id }; this.save()
      const requestText = options.sharedServerToolResult
        ? `${options.sharedServerToolResult}\n\nOriginal user request:\n${user.content}`
        : user.content
      const content = [{ type: 'text', text: requestText }, ...(options.sharedServerContext ? [{ type: 'text', text: options.sharedServerContext }] : [])]
      if (options.attachmentContext) content.push({ type: 'text', text: `[veil attachment references]\n${options.attachmentContext}\n[/veil attachment references]` })
      await this.rpc('prompt', { sessionId: link.sessionId, requestId, mode: 'queue', clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, content }, {
        signal: options.signal,
        beforeSend: message => options.onOutboundPayload?.(createHarnessOutboundPayload({ prompt: textParts(content), message })),
        onDispatch: () => {
          const current = this.group(id)
          if ((current.allowWrite === true) !== writeAuthorized) throw fail('PERMISSION_CHANGED')
          if (path.resolve(current.workdir) !== path.resolve(link.workdir)) throw fail('INVALID')
          dispatched = true
        },
      })
      link.localTurns[requestId] = user.id
      this.save()
      await options.onSessionRef?.(link.sessionId, { transport: 'legacy' })
      options.onEvent?.({ id: 'agent', type: 'status', status: 'running', title: 'process' })
      let output = '', activeTurn
      let cursor = before.asOfSeq
      const added = []
      const emitted = new Map()
      while (true) {
        if (options.signal?.aborted) { await this.rpc('cancel', { sessionId: link.sessionId }); throw new Error('LOCAL_AGENT_EXECUTION_STOPPED') }
        let history
        try { history = await this.read(link.sessionId, cursor); disconnected = false }
        catch (error) {
          if (disconnected) throw error
          disconnected = true; this.cookie = ''; await new Promise(resolve => setTimeout(resolve, 1000)); continue
        }
        options.onActivity?.()
        added.push(...history.records.map(record => record.event))
        cursor = history.cursor
        if (added.length > 10000) throw fail('LIMIT')
        const submitted = added.findIndex(event => event.type === 'user/message' && event.data?.source?.rpcId === requestId)
        if (submitted >= 0) {
          activeTurn = added[submitted].data?.turn || added.slice(0, submitted).findLast(event => event.type === 'turn/start')?.data?.turn
          const owned = added.slice(submitted)
          for (const event of harnessTimeline(owned.filter(event => event.data?.turn === activeTurn))) {
            const key = `${event.type}:${event.id}`, signature = JSON.stringify(event)
            if (emitted.get(key) === signature) continue
            emitted.set(key, signature)
            options.onEvent?.(event)
          }
          const text = owned.filter(event => event.type === 'assistant/message' && event.data?.turn === activeTurn).map(event => textParts(event.data?.message?.content)).filter(Boolean).join('\n')
          if (text && text !== output) { output = text; options.onEvent?.({ type: 'answer_delta', status: 'running', delta: output, replace: true }) }
          const ended = owned.find(event => event.type === 'turn/end' && event.data?.turn === activeTurn)
          if (ended) {
            completed = true
            if (ended.data.reason?.kind === 'aborted') throw new Error('LOCAL_AGENT_EXECUTION_STOPPED')
            if (ended.data.reason?.kind !== 'completed') throw fail('TURN_FAILED')
            if (!output.trim()) throw new Error('LOCAL_AGENT_EMPTY_RESPONSE')
            return { text: output, outcome: 'completed', sessionRef: link.sessionId }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    } catch (error) {
      if (error.harnessRejected) {
        delete link.pending
        this.save()
      }
      throw error
    } finally {
      if (completed || !dispatched) { delete link.pending; this.save() }
      this.running.delete(id)
    }
  }
}
module.exports = { HarnessWebSessions, textParts, discoverHome, homeFromCommandLine, harnessModels }
