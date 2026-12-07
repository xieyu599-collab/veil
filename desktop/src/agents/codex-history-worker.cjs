const { workerData, parentPort } = require('node:worker_threads')
const { spawn } = require('node:child_process')
const { systemChildEnvironment } = require('./cli/cli-discovery.cjs')
const { redactSecrets } = require('../security/secret-redaction.cjs')
const { runtime, action, options } = workerData
const env = { ...systemChildEnvironment(process.env, process.platform), ...(action === 'native-pump' ? runtime.executionEnvironment : {}), CODEX_HOME: runtime.home }
delete env.CODEX_THREAD_ID
const nativeQueue = ['native-enqueue', 'native-pump'].includes(action)
// Native queues belong to the VS Code database. History uses a separate read
// index; sending must never enqueue into that isolated history database.
const args = [...(!nativeQueue && runtime.sqliteHome ? ['-c', `sqlite_home=${JSON.stringify(runtime.sqliteHome.replaceAll('\\', '/'))}`] : []), 'app-server']
const child = spawn(runtime.executable, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: runtime.home })
if (child.pid) parentPort.postMessage({ kind: 'child', pid: child.pid })
let seq = 0, buffer = '', total = 0
const pending = new Map()
let done = false
let pumpThread = '', pumpTurn = '', pumpResolve
let pumpActive = false, pumpResult, pumpQuiet
const pumpCompleted = new Promise(resolve => { pumpResolve = resolve })
function finish(error, result) {
  if (done) return
  done = true
  for (const entry of pending.values()) clearTimeout(entry.timer)
  child.kill(); parentPort.postMessage({ error, result })
}
function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => reject(new Error('LOCAL_CODEX_DESKTOP_UNAVAILABLE')), 85000)
    pending.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  })
}
child.stderr.on('data', () => {})
child.on('error', () => finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
child.on('close', () => finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
child.stdin.on('error', () => finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
child.stdout.setEncoding('utf8')
child.stdout.on('data', chunk => {
  total += Buffer.byteLength(chunk)
  if (total > 64 * 1024 * 1024) return finish('LOCAL_CODEX_DESKTOP_HISTORY_LIMIT')
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
    let message
    try { message = JSON.parse(line) } catch { continue }
    if (message.method && Object.hasOwn(message, 'id')) {
      // The background observer has no approval UI. Never silently grant a
      // new permission requested by a resumed native conversation.
      child.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Approval requires the native client' } }) + '\n')
      continue
    }
    if (action === 'native-pump' && message.params?.threadId === pumpThread) {
      if (message.method === 'turn/started') { pumpActive = true; clearTimeout(pumpQuiet) }
      if (['item/started', 'item/completed'].includes(message.method) && message.params.item?.type === 'userMessage'
          && message.params.item.clientId === options.clientId) pumpTurn = message.params.turnId || pumpTurn
      if (message.method === 'turn/completed') {
        pumpActive = false
        if (!pumpTurn || message.params.turn?.id === pumpTurn) pumpResult = message.params.turn
        clearTimeout(pumpQuiet)
        pumpQuiet = setTimeout(() => { if (!pumpActive && pumpResult) pumpResolve(pumpResult) }, 1000)
      }
    }
    const entry = pending.get(message.id)
    if (!entry) continue
    pending.delete(message.id); clearTimeout(entry.timer)
    if (message.error) entry.reject(new Error(/active writer/i.test(message.error.message || '') ? 'LOCAL_CODEX_DESKTOP_BUSY' : 'LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
    else entry.resolve(message.result)
  }
})
function text(value, max = Infinity) {
  // Encoded blobs are not readable history. Bound long uninterrupted tokens
  // before the shared redactor's URL/credential patterns inspect them.
  return redactSecrets(typeof value === 'string' ? value.slice(0, max).replace(/[A-Za-z0-9_+./=-]{2048,}/g, '[encoded value omitted]') : '')
}
function compactTurn(turn) {
  return { id: turn.id, status: turn.status, startedAt: turn.startedAt, completedAt: turn.completedAt,
    error: turn.error ? { message: text(turn.error.message, 2000), codexErrorInfo: turn.error.codexErrorInfo } : null,
    items: (turn.items || []).filter((item, index, items) => ['userMessage', 'agentMessage'].includes(item.type) || index >= items.length - 300).flatMap(item => {
      if (item.type === 'userMessage') return [{ id: item.id, type: item.type, clientId: item.clientId, content: (item.content || []).flatMap(part => part.type === 'text' ? [{ type: 'text', text: text(part.text) }] : []) }]
      if (item.type === 'agentMessage') return [{ id: item.id, type: item.type, phase: item.phase, text: text(item.text) }]
      if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'reasoning'].includes(item.type)) return [{
        id: item.id, type: item.type, status: item.status, command: text(item.command, 2000),
        aggregatedOutput: text(item.aggregatedOutput, 6000), exitCode: item.exitCode,
        server: text(item.server, 100), tool: text(item.tool, 100),
        summary: (Array.isArray(item.summary) ? item.summary : []).slice(0, 8).map(v => typeof v === 'string' ? text(v, 4000) : text(v.text, 4000)),
        changes: (item.changes || []).slice(0, 20).map(v => ({ path: text(v.path, 1000), kind: v.kind })),
      }]
      return []
    }) }
}
async function main() {
  await request('initialize', { clientInfo: { name: 'veil_history', version: '1.0.0' }, ...(nativeQueue ? { capabilities: { experimentalApi: true } } : {}) })
  child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n')
  if (nativeQueue) {
    if (!/^[a-f0-9-]{36}$/i.test(options.threadId || '')) throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
    if (action === 'native-enqueue') {
      if (!/^[a-f0-9]{64}$/.test(options.clientId || '') || !Array.isArray(options.input) || options.input.length > 33) throw new Error('LOCAL_CODEX_DESKTOP_INVALID')
      const result = await request('thread/queue/add', { threadId: options.threadId, clientUserMessageId: options.clientId, input: options.input })
      if (!result.queuedSubmission?.id) throw new Error('LOCAL_CODEX_DESKTOP_UNAVAILABLE')
      return { queued: true, queueId: result.queuedSubmission.id }
    }
    pumpThread = options.threadId
    await request('thread/resume', { threadId: options.threadId, excludeTurns: true })
    const queued = await request('thread/queue/list', { threadId: options.threadId })
    // Queue removal and turn/started are separate notifications. Resume may
    // reserve this submission before publishing the started event.
    if (!queued.data?.some(row => row.id === options.queueId)) {
      for (let n = 0; n < 40 && !pumpActive && !pumpResult; n++) await new Promise(resolve => setTimeout(resolve, 50))
    }
    // Resuming can itself start the durable queue before this list returns.
    // Keep owning the process until all auto-started work has settled.
    if (!pumpActive && !pumpResult) {
      if (!queued.data?.some(row => row.id === options.queueId)) return { absent: true }
      const started = await request('thread/queue/start', { threadId: options.threadId, queuedSubmissionId: options.queueId })
      pumpTurn = started.turn?.id || ''
    }
    const turn = await pumpCompleted
    return { turnId: turn?.id, status: turn?.status || 'interrupted' }
  }
  if (action === 'list') {
    const result = await request('thread/list', { limit: 100, cursor: options.cursor || null, sourceKinds: ['cli', 'vscode', 'exec', 'appServer'], modelProviders: [] })
    return { data: (result.data || []).map(t => ({ id: t.id, name: text(t.name || t.preview, 160), cwd: t.cwd, updatedAt: t.updatedAt, modelProvider: t.modelProvider })), nextCursor: result.nextCursor }
  }
  const metadata = await request('thread/read', { threadId: options.threadId, includeTurns: false })
  const result = await request('thread/turns/list', { threadId: options.threadId, limit: 5, cursor: options.cursor || null, sortDirection: 'desc', itemsView: 'full' })
  return { thread: { id: metadata.thread.id, cwd: metadata.thread.cwd, name: text(metadata.thread.name || metadata.thread.preview, 160), createdAt: metadata.thread.createdAt,
    status: metadata.thread.status, turns: (result.data || []).map(compactTurn).reverse() }, nextCursor: result.nextCursor || null }
}
main().then(result => {
  if (Buffer.byteLength(JSON.stringify(result)) > 4 * 1024 * 1024) return finish('LOCAL_CODEX_DESKTOP_HISTORY_LIMIT')
  finish(null, result)
}).catch(error => finish(/^LOCAL_CODEX_DESKTOP_/.test(error.message) ? error.message : 'LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
