const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { prepareCommand } = require('./cli-discovery.cjs')
const { childEnvironment, agentExecutionError, failedAgentProcessError } = require('./cli-process-support.cjs')
const { createRuntimeEventEmitter, redactChildSecrets } = require('./cli-runtime-event-sanitizer.cjs')
const { codexRuntimeEvents } = require('./cli-runtime-event-mappers.cjs')
const { requireTerminalAgentResult } = require('../agent-runtime-contract.cjs')
const { createCodexOutboundPayload } = require('../../collaboration/outbound-payload.cjs')
const { attachmentPaths, codexSandbox } = require('./cli-invocations.cjs')
const { stripExactVeilPromptEcho } = require('./cli-output-parsers.cjs')

const runtimes = new Map()
const MAX_BYTES = 8 * 1024 * 1024
const IDLE_MS = 5 * 60 * 1000

function runtimeIdentity(agent, cwd, env, options) {
  let configuration = ''
  try { const stat = fs.statSync(path.join(env.CODEX_HOME, 'config.toml')); configuration = `${stat.mtimeMs}:${stat.size}` } catch {}
  return createHash('sha256').update(JSON.stringify([
    agent.executable, cwd, options.sandbox || 'read-only', options.codexFullAccess === true, options.codexSqliteHome || '',
    configuration,
    options.modelGroupId || '', options.memoryTools?.tools || null,
    Object.entries(env).sort(([a], [b]) => a.localeCompare(b)),
  ])).digest('hex')
}

function createRuntime(agent, cwd, env, options) {
  const platform = options.platform || process.platform
  const sqliteHome = typeof options.codexSqliteHome === 'string' && path.isAbsolute(options.codexSqliteHome) ? options.codexSqliteHome : ''
  let desktopTools = false
  try {
    const config = fs.readFileSync(path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8')
    desktopTools = /^\s*\[mcp_servers\.tolaria\]\s*$/m.test(config)
  } catch {}
  const args = [...(sqliteHome ? ['-c', `sqlite_home=${JSON.stringify(sqliteHome.replaceAll('\\', '/'))}`] : []),
    ...(desktopTools ? ['-c', 'mcp_servers.tolaria.enabled=false'] : []), 'app-server']
  const prepared = prepareCommand(agent.executable, args, { platform })
  const child = (options.spawnFn || spawn)(prepared.command, prepared.args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  let sequence = 0
  let buffer = ''
  let stderr = ''
  const runtime = { child, turn: null, dead: false, idle: null, threadId: '' }
  const failure = detail => failedAgentProcessError(redactChildSecrets(detail || stderr, env), { kind: 'codex', sessionRef: runtime.threadId })
  runtime.send = value => {
    const line = JSON.stringify(value) + '\n'
    if (Buffer.byteLength(line) > MAX_BYTES) throw agentExecutionError('LOCAL_AGENT_SEND_FAILED')
    if (runtime.dead) throw failure()
    child.stdin.write(line)
  }
  runtime.destroy = error => {
    if (runtime.dead) return
    runtime.dead = true
    clearTimeout(runtime.idle)
    for (const [key, value] of runtimes) if (value === runtime) runtimes.delete(key)
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error || failure()) }
    pending.clear()
    runtime.turn?.finish(error || failure())
    if (platform === 'win32' && child.pid && !options.spawnFn) {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => child.kill())
    } else child.kill()
  }
  runtime.request = (method, params, beforeSend) => new Promise((resolve, reject) => {
    const id = ++sequence
    const message = { id, method, params }
    const timer = setTimeout(() => {
      pending.delete(id)
      const error = agentExecutionError('LOCAL_AGENT_SEND_FAILED')
      reject(error)
      runtime.destroy(error)
    }, 60000)
    pending.set(id, { resolve, reject, timer, method })
    Promise.resolve().then(() => beforeSend?.(message)).then(() => {
      if (pending.has(id)) runtime.send(message)
    }).catch(error => {
      clearTimeout(timer); pending.delete(id); reject(error)
    })
  })
  child.stdin.on('error', error => runtime.destroy(failure(error.message)))
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-65536); runtime.turn?.activity() })
  child.on('error', error => runtime.destroy(failure(error.message)))
  child.on('close', () => runtime.destroy(failure()))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    runtime.turn?.activity()
    buffer += chunk
    if (Buffer.byteLength(buffer) > MAX_BYTES) return runtime.destroy(agentExecutionError('LOCAL_AGENT_OUTPUT_LIMIT_EXCEEDED'))
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method && Object.hasOwn(message, 'id')) {
        if (message.method === 'item/tool/call') {
          const active = runtime.turn
          Promise.resolve().then(() => active?.callTool(message.params || {})).then(value => {
            if (!value || runtime.turn !== active) throw Error('TOOL_UNAVAILABLE')
            runtime.send({ id: message.id, result: { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] } })
          }).catch(error => {
            const code=/^MEMORY_[A-Z_]{1,60}$/.test(error?.message||'')?error.message:'MEMORY_UNAVAILABLE'
            try { if (!runtime.dead) runtime.send({ id: message.id, result: { success: false, contentItems: [{ type: 'inputText', text: code + ': Local memory lookup failed. Distinguish disabled sharing, invalid/expired cursors and read limits; do not infer missing conversations or facts from this error.' }] } }) }
            catch (error) { runtime.destroy(error) }
          })
          continue
        }
        // The native sandbox remains authoritative. Unhandled requests fail closed.
        const params = message.params || {}
        const relative = typeof params.cwd === 'string' ? path.relative(cwd, params.cwd) : '..'
        const withinWorkspace = !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)
        const scopedCommand = message.method === 'item/commandExecution/requestApproval'
          && withinWorkspace && !params.additionalPermissions && !params.networkApprovalContext
        const scopedFileChange = message.method === 'item/fileChange/requestApproval' && !params.grantRoot
        const authorized = options.sandbox === 'workspace-write' && runtime.turn
          && params.threadId === runtime.threadId && (scopedCommand || scopedFileChange)
        const result = message.method === 'item/permissions/requestApproval'
          ? { permissions: {}, scope: 'turn' }
          : /requestApproval$/.test(message.method) ? { decision: authorized ? 'accept' : 'decline' } : null
        try { runtime.send(result ? { id: message.id, result } : { id: message.id, error: { code: -32601, message: 'Unsupported client request' } }) } catch (error) { runtime.destroy(error) }
      } else if (Object.hasOwn(message, 'id')) {
        const request = pending.get(message.id)
        if (!request) continue
        clearTimeout(request.timer); pending.delete(message.id)
        if (message.error) {
          const detail = String(message.error.message || '')
          const error = /already has an active writer/i.test(detail) ? new Error('LOCAL_CODEX_DESKTOP_BUSY')
            : request.method === 'turn/steer' ? new Error('LOCAL_AGENT_STEER_UNAVAILABLE')
            : /thread.*(?:not found|invalid)|no.*thread/i.test(detail) ? agentExecutionError('LOCAL_AGENT_SESSION_INVALID') : failure(detail)
          request.reject(error)
        } else request.resolve(message.result)
      } else {
        try { runtime.turn?.receive(message) } catch (error) { runtime.destroy(error) }
      }
    }
  })
  runtime.ready = runtime.request('initialize', { clientInfo: { name: 'co_worker', version: '1.0.9' }, ...(options.memoryTools ? { capabilities: { experimentalApi: true } } : {}) })
    .then(() => runtime.send({ method: 'initialized', params: {} }))
  runtime.ready.catch(() => {})
  return runtime
}

function toolItem(item) {
  const types = { commandExecution: 'command_execution', fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search' }
  return { ...item, type: types[item.type] || item.type,
    ...(Array.isArray(item.summary) ? { summary: item.summary.map(value => typeof value === 'string' ? value : value.text || '').join('\n') } : {}),
    status: item.status === 'inProgress' ? 'in_progress' : item.status,
    aggregated_output: item.aggregatedOutput, output: item.aggregatedOutput,
    exit_code: item.exitCode }
}

async function runCodexAppServer(agent, prompt, cwd, options = {}) {
  if (options.signal?.aborted) throw agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED')
  options = { ...options, sandbox: codexSandbox(options.sandbox) }
  const env = childEnvironment(agent, cwd, options, options.platform || process.platform)
  let identity = runtimeIdentity(agent, cwd, env, options)
  let sessionRef = String(options.sessionRef || '')
  let runtime = sessionRef ? runtimes.get(`${identity}:${sessionRef}`) : null
  if (!runtime && sessionRef && options.memoryTools && !options.codexSharedThread) {
    const recovered = await options.onSessionInvalidated?.({ kind: 'codex', sessionRef, transport: 'legacy' })
    if (recovered?.prompt) { prompt = recovered.prompt; sessionRef = '' }
    else {
      // Permission continuations and isolated reviews cannot rebuild history.
      // Preserve their native session rather than injecting tools into it.
      options = { ...options, memoryTools: undefined }
      identity = runtimeIdentity(agent, cwd, env, options)
      runtime = runtimes.get(`${identity}:${sessionRef}`)
    }
  }
  if (!runtime || runtime.dead) {
    if (runtimes.size >= 16) [...runtimes.values()].find(item => !item.turn)?.destroy()
    runtime = createRuntime(agent, cwd, env, options)
  }
  if (runtime.turn) throw agentExecutionError('LOCAL_AGENT_ATTEMPT_RUNNING')
  clearTimeout(runtime.idle)
  const progress = new Map()
  const events = createRuntimeEventEmitter({ ...options, workdir: cwd, onEvent(event) {
    if (['tool_start', 'tool_update', 'tool_result_summary'].includes(event.type)) {
      if (progress.has(event.id) || progress.size < 8) progress.set(event.id, event)
      try { options.onProgress?.(event) } catch {}
    }
    return options.onEvent?.(event)
  } }, env)
  const items = new Map()
  if (options.memoryTools?.instructions) prompt += '\n\n<veil-memory-access>\n' + options.memoryTools.instructions + '\n</veil-memory-access>'
  let turnId = ''
  let finished = false
  let stopRequested = false
  let retrying = false
  let turnFailure = null
  let stopTimer
  let timeout
  let resolveTurn, rejectTurn
  const completion = new Promise((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject })
  completion.catch(() => {})
  const fullText = () => [...items.values()].filter(item => item.type === 'agentMessage' && item.phase !== 'commentary').map(item => item.text || '').join('\n')
  const finish = (error, status = error ? 'failed' : 'completed') => {
    if (finished) return
    finished = true
    clearTimeout(stopTimer)
    if (error) { events.finalize({ status }); rejectTurn(error) }
    else {
      try {
        const output = requireTerminalAgentResult({ text: stripExactVeilPromptEcho(redactChildSecrets(fullText(), env), prompt), sessionRef: runtime.threadId, outcome: 'completed' })
        if (!output.text.trim()) throw agentExecutionError('LOCAL_AGENT_EMPTY_RESPONSE')
        events.finalize({ text: output.text, status: 'completed' }); resolveTurn({ ...output, ...(progress.size ? { progress: [...progress.values()] } : {}) })
      } catch (caught) { events.finalize({ status: 'failed' }); rejectTurn(caught) }
    }
  }
  const activity = () => { try { options.onActivity?.() } catch {} }
  runtime.turn = { finish, activity, async callTool(params) {
    if (finished || options.signal?.aborted || !options.memoryTools || !turnId || params.threadId !== runtime.threadId || params.turnId !== turnId
      || params.namespace || !options.memoryTools.tools.some(t => t.name === params.tool)) throw Error('TOOL_UNAVAILABLE')
    const event = { id: `memory-${params.callId}`, title: params.tool }
    events.emit({ ...event, type: 'tool_start', status: 'running' })
    try {
      const result = await options.memoryTools.call(params.tool, params.arguments)
      if (finished || options.signal?.aborted) throw Error('TOOL_UNAVAILABLE')
      if (JSON.stringify(result).length > 12000) throw Error('TOOL_OUTPUT_LIMIT')
      events.emit({ ...event, type: 'tool_result_summary', status: 'completed', detail: JSON.stringify({ results: result.messages?.length ?? result.conversations?.length ?? 0, nextPage: Boolean(result.nextCursor) }) })
      return result
    } catch (error) {
      events.emit({ ...event, type: 'tool_result_summary', status: 'failed' })
      throw error
    }
  }, receive(message) {
    if (finished) return
    const params = message.params || {}
    if (params.threadId && runtime.threadId && params.threadId !== runtime.threadId) return
    if (params.turnId && turnId && params.turnId !== turnId) return
    if (message.method === 'turn/started') turnId = params.turn?.id || turnId
    if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = params.item
      if (!item?.id) return
      const previous = items.get(item.id)
      items.set(item.id, { ...previous, ...item })
      if (item.type === 'agentMessage') {
        if (message.method === 'item/completed' && item.phase === 'commentary') events.emit({ id: item.id, type: 'commentary', status: 'completed', summary: item.text })
      } else if (!['contextCompaction', 'userMessage'].includes(item.type)) {
        const phase = message.method === 'item/started' ? 'item.started' : 'item.completed'
        for (const event of codexRuntimeEvents({ type: phase, item: toolItem(item) })) events.emit(event)
      }
    } else if (message.method === 'item/agentMessage/delta') {
      if (retrying) {
        retrying = false
        events.emit({ id: 'codex-retry', type: 'warning', status: 'completed', title: 'Reconnected' })
      }
      const item = items.get(params.itemId) || { id: params.itemId, type: 'agentMessage', text: '' }
      item.text = (item.text || '') + String(params.delta || '')
      items.set(params.itemId, item)
      if (item.phase !== 'commentary') events.emit({ type: 'answer_delta', status: 'running', delta: params.delta })
    } else if (message.method === 'item/commandExecution/outputDelta') {
      const item = items.get(params.itemId)
      if (item) {
        item.aggregatedOutput = ((item.aggregatedOutput || '') + String(params.delta || '')).slice(-12000)
        events.emit({ id: item.id, type: 'tool_update', status: 'running', title: 'Bash', summary: item.command, detail: item.aggregatedOutput })
      }
    } else if (message.method === 'item/reasoning/summaryTextDelta') {
      const item = items.get(params.itemId) || { type: 'reasoning', summary: '' }
      item.summary = (String(item.summary || '') + String(params.delta || '')).slice(-4000)
      items.set(params.itemId, item)
      events.emit({ id: params.itemId, type: 'reasoning_summary', status: 'running', summary: item.summary })
    } else if (message.method === 'error') {
      const nativeError = params.error || {}
      const failure = failedAgentProcessError(redactChildSecrets(nativeError.message || '', env), {
        kind: 'codex', sessionRef: runtime.threadId,
        codexErrorInfo: nativeError.codexErrorInfo || nativeError.codex_error_info,
      })
      if (['LOCAL_AGENT_SAFETY_BLOCKED', 'LOCAL_AGENT_HISTORY_INCOMPLETE'].includes(failure.code)) {
        // A terminal refusal/history error is not a reconnect. Stop the child
        // instead of allowing a misleading native willRetry flag to replay it.
        runtime.destroy(failure)
        return
      }
      if (params.willRetry) {
        retrying = true
        events.emit({ id: 'codex-retry', type: 'warning', status: 'waiting', title: 'Reconnecting', summary: params.error?.message || 'Reconnecting' })
      } else turnFailure = params.error || null
    } else if (message.method === 'turn/completed') {
      const status = params.turn?.status
      if (stopRequested || status === 'interrupted') finish(agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED'), 'stopped')
      else if (status === 'failed') {
        const error = params.turn?.error || turnFailure || {}
        finish(failedAgentProcessError(redactChildSecrets(error.message || '', env), {
          kind: 'codex', sessionRef: runtime.threadId, codexErrorInfo: error.codexErrorInfo || error.codex_error_info,
        }))
      }
      else finish()
    }
  } }
  const interrupt = () => {
    stopRequested = true
    if (turnId) runtime.request('turn/interrupt', { threadId: runtime.threadId, turnId }).catch(() => {})
    else runtime.destroy(agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED'))
    stopTimer = setTimeout(() => runtime.destroy(agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED')), 3000)
  }
  options.signal?.addEventListener('abort', interrupt, { once: true })
  try {
    await runtime.ready
    const fullAccess = options.sandbox === 'workspace-write' && options.codexFullAccess === true
    const approvalPolicy = options.sandbox === 'workspace-write' && !fullAccess ? 'on-request' : 'never'
    const settings = { cwd, approvalPolicy, sandbox: fullAccess ? 'danger-full-access' : options.sandbox === 'workspace-write' ? 'workspace-write' : 'read-only', ...(options.model ? { model: options.model } : {}) }
    if (!runtime.threadId) {
      const thread = await runtime.request(sessionRef ? 'thread/resume' : 'thread/start', { ...settings, ...(sessionRef ? { threadId: sessionRef, ...(options.codexPaginatedHistory ? { excludeTurns: true } : {}) } : options.memoryTools ? { dynamicTools: options.memoryTools.tools } : {}) })
      runtime.threadId = thread.thread?.id
      runtime.sandboxPolicy = thread.sandbox
      if (!runtime.threadId) throw agentExecutionError('LOCAL_AGENT_SESSION_INVALID')
      runtimes.set(`${identity}:${runtime.threadId}`, runtime)
      await options.onSessionRef?.(runtime.threadId, { transport: 'legacy' })
    }
    if (options.signal?.aborted) throw agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED')
    const input = [{ type: 'text', text: prompt }, ...attachmentPaths('codex', options.attachments).map(path => ({ type: 'localImage', path }))]
    const recordPayload = message => options.onOutboundPayload?.(createCodexOutboundPayload({ prompt: message.params.input.filter(item => item.type === 'text').map(item => item.text).join('\n'), message }))
    const networkAccess = runtime.sandboxPolicy?.networkAccess === true
    const sandboxPolicy = fullAccess ? { type: 'dangerFullAccess' } : options.sandbox === 'workspace-write'
      ? { type: 'workspaceWrite', writableRoots: [cwd], networkAccess, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
      : { type: 'readOnly', networkAccess }
    const accepted = await runtime.request('turn/start', { threadId: runtime.threadId, input, cwd, approvalPolicy, sandboxPolicy, ...(options.model ? { model: options.model } : {}), ...(options.reasoningEffort ? { effort: options.reasoningEffort } : {}) }, recordPayload)
    turnId = accepted.turn?.id || turnId
    const steer = async text => {
      if (finished || !turnId || options.signal?.aborted) throw new Error('LOCAL_AGENT_STEER_UNAVAILABLE')
      await runtime.request('turn/steer', { threadId: runtime.threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] }, recordPayload)
      return true
    }
    if (!finished) {
      await options.onInteractiveReady?.({ steer })
      if (!finished) events.emit({ id: 'interaction', type: 'status', status: 'running', title: 'steering_ready' })
    }
    if (options.timeoutMs > 0) timeout = setTimeout(interrupt, options.timeoutMs)
    return await completion
  } catch (error) {
    finish(error, options.signal?.aborted ? 'stopped' : 'failed')
    runtime.destroy(error)
    throw error
  } finally {
    clearTimeout(timeout); clearTimeout(stopTimer)
    options.signal?.removeEventListener('abort', interrupt)
    await options.onInteractiveReady?.(null)
    runtime.turn = null
    if (options.codexSharedThread) runtime.destroy()
    else if (!runtime.dead) {
      runtime.idle = setTimeout(() => runtime.destroy(), IDLE_MS)
      runtime.idle.unref?.()
    }
  }
}

async function shutdownCodexAppServers() {
  for (const runtime of new Set(runtimes.values())) runtime.destroy(agentExecutionError('LOCAL_AGENT_EXECUTION_STOPPED'))
  runtimes.clear()
}

module.exports = { runCodexAppServer, shutdownCodexAppServers }
