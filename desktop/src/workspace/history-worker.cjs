const { parentPort } = require('node:worker_threads')
const memory = require('./history-memory.cjs')
let workspace = { state: { groups: [], messages: [] } }
const messages = new Map()
const turns = new Map()
parentPort.on('message', request => {
  try {
    workspace.storagePath = request.storagePath
    workspace.state.groups = request.groups
    for (const id of request.removed) messages.delete(id)
    for (const message of request.changed) messages.set(message.id, message)
    workspace.state.messages = request.order.map(id => messages.get(id)).filter(Boolean)
    let result
    if (request.operation === 'tool') {
      const input = request.input
      if (!turns.has(input.turn)) {
        if (turns.size >= 32) turns.delete(turns.keys().next().value)
        turns.set(input.turn, require('./conversation-memory-tools.cjs').createConversationMemoryTools(workspace,input.groupId,{disabled:input.disabled,kinds:input.kinds ? new Set(input.kinds) : null}))
      }
      // Calls are synchronous until their resolved promise; keep requests ordered.
      turns.get(input.turn).call(input.name,input.args).then(value=>parentPort.postMessage({id:request.id,result:value}),error=>parentPort.postMessage({id:request.id,error:/^MEMORY_[A-Z_]{1,60}$/.test(error.message)?error.message:'MEMORY_UNAVAILABLE'}))
      return
    }
    result = request.operation === 'search' ? memory.searchHistory(workspace, request.input) : memory.attachHistory(workspace, request.input)
    parentPort.postMessage({ id: request.id, result })
  } catch (error) { parentPort.postMessage({ id: request.id, error: /^(?:HISTORY|PERSONAL_MEMORY)_/.test(error.message) ? error.message : 'HISTORY_UNAVAILABLE' }) }
})
