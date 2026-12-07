const { Worker } = require('node:worker_threads')
const path = require('node:path')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const workers = new WeakMap()
function get(workspace) {
  let entry = workers.get(workspace)
  if (entry) return entry
  const worker = new Worker(path.join(__dirname, 'history-worker.cjs'))
  entry = { worker, pending: new Map(), cache: new Map(), sequence: 0 }
  workers.set(workspace, entry)
  worker.unref()
  const fail = () => { for (const p of entry.pending.values()) { clearTimeout(p.timer); p.reject(Error('HISTORY_UNAVAILABLE')) }; entry.pending.clear(); if (workers.get(workspace) === entry) workers.delete(workspace) }
  worker.on('message', message => {
    const pending = entry.pending.get(message.id)
    if (!pending) return
    clearTimeout(pending.timer); entry.pending.delete(message.id)
    if (!entry.pending.size) worker.unref()
    message.error ? pending.reject(Error(message.error)) : pending.resolve(message.result)
  })
  worker.on('error', fail)
  worker.on('exit', fail)
  return entry
}
function run(workspace, operation, input) {
  if (operation === 'attach' && input.historyContext === false) {
    const { historyContext, ...request } = input
    return Promise.resolve(request)
  }
  if (operation === 'attach' && input.historyContext == null && workspace.state.groups.some(g=>g.id===input.groupId)) {
    const settings = require('./history-settings.cjs').getHistorySettings(workspace,input.groupId)
    if (settings.globalExcluded || (!settings.globalEnabled && !settings.enabled)) return Promise.resolve(input)
  }
  const entry = get(workspace), changed = [], order = [], ids = new Set()
  for (const message of workspace.state.messages) {
    if (!['user','agent'].includes(message.role)) continue
    const row = { id: message.id, groupId: message.groupId, role: message.role, agentKind: message.agentKind, content: message.content, createdAt: message.createdAt }
    const old = entry.cache.get(row.id)
    if (!old || Object.keys(row).some(k => old[k] !== row[k])) { changed.push(row); entry.cache.set(row.id, row) }
    order.push(row.id); ids.add(row.id)
  }
  const removed = [...entry.cache.keys()].filter(id => !ids.has(id))
  for (const id of removed) entry.cache.delete(id)
  const id = ++entry.sequence
  const originals = new Map(entry.cache)
  const configuration = () => ['personal-memory.json','history-settings.json'].map(name => {
    try { return fs.readFileSync(path.join(path.dirname(workspace.storagePath),'veil-private',name),'utf8') } catch (error) { if(error.code==='ENOENT')return '';throw error }
  }).join('\n')
  const beforeConfiguration = configuration()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { entry.worker.terminate(); reject(Error('HISTORY_UNAVAILABLE')) }, 30000)
    entry.pending.set(id, { resolve(result) {
      try {
        if (configuration() !== beforeConfiguration) throw Error('HISTORY_SOURCE_CHANGED')
        let refs = operation === 'search' ? result : result?.messages || []
        if (operation === 'attach') {
          const match = result.text?.match(/<veil-history-context>\n[^\n]*\n(\[[\s\S]*\])\n<\/veil-history-context>$/)
          refs = match ? JSON.parse(match[1]) : []
        }
        const current = new Map(workspace.state.messages.map(m=>[m.id,m]))
        for (const ref of refs) {
          const old = originals.get(ref.messageId), message = current.get(ref.messageId)
          if (!old || !message || Object.keys(old).some(k=>old[k]!==message[k]) || !workspace.state.groups.some(g=>g.id===message.groupId)) throw Error('HISTORY_SOURCE_CHANGED')
        }
        resolve(result)
      } catch(error) { reject(error) }
    }, reject, timer }); entry.worker.ref()
    try { entry.worker.postMessage({ id, operation, input, storagePath: workspace.storagePath, groups: workspace.state.groups.map(g => ({ id:g.id, name:g.name, directAgentKind:g.directAgentKind, conversationType:g.conversationType })), changed, removed, order }) }
    catch { entry.worker.terminate(); reject(Error('HISTORY_UNAVAILABLE')) }
  })
}
async function close(workspace) {
  const entry = workers.get(workspace)
  if (entry) { workers.delete(workspace); await entry.worker.terminate() }
}
function tools(workspace, groupId, options = {}) {
  const api = require('./conversation-memory-tools.cjs').createConversationMemoryTools(workspace, groupId, options)
  const turn = randomUUID()
  return { tools: api.tools, instructions: api.instructions, async call(name,args) {
    if (options.signal?.aborted) throw Error('MEMORY_DISABLED')
    const result = await run(workspace,'tool',{turn,groupId,name,args,disabled:options.disabled,kinds:options.kinds ? [...options.kinds] : null})
    if (options.signal?.aborted) throw Error('MEMORY_DISABLED')
    return result
  } }
}
module.exports = { attach: (w,input) => run(w,'attach',input), search: (w,input) => run(w,'search',input), close, tools }
