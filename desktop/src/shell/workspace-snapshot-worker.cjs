const { parentPort } = require('node:worker_threads')
let previous = new Map()
parentPort.on('message', snapshot => {
  const next = new Map(), changed = []
  for (const message of snapshot.messages || []) {
    const serialized = JSON.stringify(message)
    next.set(message.id, serialized)
    if (previous.get(message.id) !== serialized) changed.push(message)
  }
  const removed = [...previous.keys()].filter(id=>!next.has(id))
  previous = next
  parentPort.postMessage({ ...snapshot, messages: changed, messageOrder: [...next.keys()], removedMessages: removed, workspaceDelta: true })
})
