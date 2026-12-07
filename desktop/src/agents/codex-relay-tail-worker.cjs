const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { workerData, parentPort } = require('node:worker_threads')
const { redactSecrets } = require('../security/secret-redaction.cjs')
const { runtime, options } = workerData
const MAX_READ = 4 * 1024 * 1024
const safe = (value, max = 32000) => redactSecrets(String(value || '').slice(0, max).replace(/[A-Za-z0-9_+./=-]{2048,}/g, '[encoded value omitted]'))
const key = value => createHash('sha256').update(value).digest('hex').slice(0, 32)
// Native tool results can be text content blocks. Project only their public
// text; never serialize image payloads, metadata or tool arguments.
function resultText(value) {
  if (typeof value === 'string') return safe(value, 4000)
  const blocks = Array.isArray(value) ? value : Array.isArray(value?.content) ? value.content : []
  let text = ''
  for (const block of blocks.slice(0, 128)) {
    if (!['input_text', 'output_text', 'text'].includes(block?.type) || typeof block.text !== 'string') continue
    text += (text ? '\n' : '') + block.text.slice(0, 4000 - text.length)
    if (text.length >= 4000) break
  }
  return safe(text, 4000)
}

function readTail() {
  const home = fs.realpathSync(runtime.home), file = fs.realpathSync(options.file)
  const relative = path.relative(path.join(home, 'sessions'), file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('invalid')
  const fd = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(fd)
    const header = Buffer.alloc(Math.min(stat.size, 512 * 1024))
    fs.readSync(fd, header, 0, header.length, 0)
    const meta = JSON.parse(header.toString('utf8').split('\n')[0])
    if (meta.type !== 'session_meta' || meta.payload?.id !== options.threadId) throw new Error('invalid')
    const previous = options.cursor
    const resume = previous?.file === file && previous.offset <= stat.size && previous.identity === `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
    let offset = resume ? previous.offset : Math.max(0, stat.size - MAX_READ)
    const bytes = Buffer.alloc(Math.min(MAX_READ, stat.size - offset))
    fs.readSync(fd, bytes, 0, bytes.length, offset)
    const last = bytes.lastIndexOf(10)
    if (last < 0) return { ...(resume ? previous : { file, identity: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, turns: [] }),
      offset: offset + (bytes.length === MAX_READ ? bytes.length : 0), skipping: bytes.length === MAX_READ || previous?.skipping === true, more: bytes.length === MAX_READ }
    let start = (!resume && offset > 0 || previous?.skipping) ? bytes.indexOf(10) + 1 : 0
    const turns = resume ? previous.turns : []
    let cwd = resume ? previous.cwd || meta.payload.cwd : meta.payload.cwd
    let turn = turns.at(-1)
    let droppedItems = resume ? previous.droppedItems || 0 : 0
    const begin = (id, timestamp) => {
      if (turn?.id === id) return
      turn = { id, status: 'inProgress', startedAt: Date.parse(timestamp) / 1000 || 0, items: [], nativeLive: true }
      turns.push(turn); if (turns.length > 5) turns.shift()
    }
    // A cold read can start in the middle of a long turn, after task_started
    // and turn_context have fallen outside the bounded window. Recover its
    // identity from the first public turn marker before processing that window.
    // Never infer a turn from reasoning/instruction bodies or tool arguments.
    if (!turn) {
      let scan = start
      while (scan <= last) {
        const end = bytes.indexOf(10, scan)
        if (end < 0) break
        let row
        try { row = JSON.parse(bytes.subarray(scan, end).toString('utf8')) } catch { scan = end + 1; continue }
        scan = end + 1
        const p = row.payload || {}
        const marker = row.type === 'token_usage_record' || row.type === 'turn_context'
          || row.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted', 'task_failed'].includes(p.type)
        if (!marker || typeof p.turn_id !== 'string') continue
        if (row.type === 'token_usage_record' || row.type === 'event_msg' && p.type !== 'task_started') begin(p.turn_id, row.timestamp)
        break
      }
    }
    const put = item => {
      if (!turn) return
      const index = turn.items.findIndex(row => row.id === item.id)
      if (index >= 0) turn.items[index] = item
      else turn.items.push(item)
      // Preserve all question/answer items and the newest public actions.
      if (turn.items.length > 240) {
        const old = turn.items.findIndex(row => !['userMessage', 'agentMessage'].includes(row.type))
        if (old >= 0) { turn.items.splice(old, 1); droppedItems++ }
      }
    }
    const assistant = (text, phase, position) => {
      text = safe(text, 160000)
      if (!text || turn.items.some(i => i.type === 'agentMessage' && i.phase === phase && i.text === text)) return
      put({ id: phase === 'final_answer' ? 'live-answer' : `live-comment-${position}`, type: 'agentMessage', phase, text, nativeLive: true })
    }
    const user = (text, clientId, position) => {
      text = safe(text, 160000)
      if (!text) return
      const previous = turn.items.find(i => i.type === 'userMessage' && i.content?.[0]?.text === text)
      const item = { id: previous?.id || `live-user-${key(turn.id + ':' + (clientId || position))}`, type: 'userMessage',
        ...(clientId ? { clientId: safe(clientId, 160) } : {}), content: [{ type: 'text', text }] }
      put(item)
    }
    while (start <= last) {
      const end = bytes.indexOf(10, start)
      if (end < 0 || end > last) break
      let record
      try { record = JSON.parse(bytes.subarray(start, end).toString('utf8')) } catch { start = end + 1; continue }
      const position = offset + start
      start = end + 1
      const p = record.payload || {}, timestamp = record.timestamp
      if (!turn && record.type === 'token_usage_record' && typeof p.turn_id === 'string') begin(p.turn_id, timestamp)
      if (record.type === 'turn_context' || record.type === 'event_msg' && p.type === 'task_started') {
        if (record.type === 'turn_context' && path.isAbsolute(p.cwd || '')) cwd = p.cwd
        if (typeof p.turn_id === 'string') begin(p.turn_id, timestamp)
        continue
      }
      // Raw reasoning, encrypted content, instruction bodies and tool inputs
      // never cross the worker boundary. Only explicit public event families.
      if (!turn) continue
      if (record.type === 'event_msg') {
        if (p.type === 'user_message') user(p.message, p.client_id, position)
        else if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
          user((p.item.content || []).filter(b => ['Text', 'text', 'input_text'].includes(b.type) && typeof b.text === 'string').map(b => b.text).join('\n'), p.item.client_id, position)
        }
        else if (p.type === 'agent_message') {
          assistant(p.message, p.phase || 'final_answer', position)
        } else if (['task_complete', 'turn_aborted', 'task_failed'].includes(p.type) && (!p.turn_id || p.turn_id === turn.id)) {
          turn.status = p.type === 'task_complete' ? 'completed' : p.type === 'task_failed' ? 'failed' : 'interrupted'
          turn.completedAt = Date.parse(timestamp) / 1000 || 0
          if (p.type === 'task_complete' && p.last_agent_message && !turn.items.some(i => i.id === 'live-answer')) {
            put({ id: 'live-answer', type: 'agentMessage', phase: 'final_answer', text: safe(p.last_agent_message, 160000), nativeLive: true })
          }
          for (const item of turn.items) if (item.status === 'inProgress') item.status = 'interrupted'
        }
      } else if (record.type === 'response_item') {
        if (p.type === 'message' && p.role === 'assistant' && ['commentary', 'final_answer'].includes(p.phase)) {
          assistant((p.content || []).filter(b => b.type === 'output_text' && typeof b.text === 'string').map(b => b.text).join('\n'), p.phase, position)
        } else if (['function_call', 'custom_tool_call'].includes(p.type)) {
          put({ id: `live-tool-${p.call_id || position}`, type: 'commandExecution', command: safe(p.name, 120), status: 'inProgress' })
        } else if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
          const id = `live-tool-${p.call_id || position}`, old = turn.items.find(i => i.id === id)
          put({ ...old, id, type: 'commandExecution', command: old?.command || 'tool', status: 'completed', aggregatedOutput: resultText(p.output) })
        }
      }
    }
    offset += last + 1
    const result = { file, offset, cwd, identity: `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, turns, droppedItems, more: offset < stat.size }
    if (Buffer.byteLength(JSON.stringify(result)) > 2 * 1024 * 1024) throw new Error('large')
    return result
  } finally { fs.closeSync(fd) }
}
try { parentPort.postMessage({ result: readTail() }) }
catch { parentPort.postMessage({ error: 'LOCAL_CODEX_DESKTOP_UNAVAILABLE' }) }
