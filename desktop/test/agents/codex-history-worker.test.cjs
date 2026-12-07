const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { redactSecrets } = require('../../src/security/secret-redaction.cjs')

async function readPage(items) {
  let killed = false
  const messages = []
  const source = fs.readFileSync(path.join(__dirname, '../../src/agents/codex-history-worker.cjs'), 'utf8')
  let complete
  const result = new Promise(resolve => { complete = resolve })
  const child = new EventEmitter()
  Object.assign(child, { pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: new EventEmitter(), kill() { killed = true } })
  child.stdout.setEncoding = () => {}
  child.stdin.write = line => {
    const request = JSON.parse(line)
    if (!request.id) return
    const response = request.method === 'thread/read'
      ? { thread: { id: 'thread', cwd: 'C:/workspace' } }
      : request.method === 'thread/turns/list'
        ? { data: [{ id: 'turn', items }], nextCursor: 'older' }
        : {}
    queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: request.id, result: response }) + '\n'))
  }
  vm.runInNewContext(source, { Buffer, process: { env: {}, platform: 'win32' }, setTimeout, clearTimeout,
    require(name) {
      if (name === 'node:worker_threads') return { workerData: { runtime: { executable: 'codex', home: 'C:/home' }, action: 'read', options: { threadId: 'thread' } },
        parentPort: { postMessage(value) { messages.push(value); if (value.kind !== 'child') complete(value) } } }
      if (name === 'node:child_process') return { spawn: () => child }
      if (name.endsWith('cli-discovery.cjs')) return { systemChildEnvironment: () => ({}) }
      if (name.endsWith('secret-redaction.cjs')) return { redactSecrets }
      throw new Error(name)
    },
  })
  return { value: await result, killed, messages }
}

test('paged history retains both question and final answer across more than 300 tool items', async () => {
  const question = 'A readable question. '.repeat(9000)
  const items = [{ id: 'q', type: 'userMessage', content: [{ type: 'text', text: question }] },
    ...Array.from({ length: 400 }, (_, i) => ({ id: `tool${i}`, type: 'commandExecution', aggregatedOutput: 'x'.repeat(8000) })),
    { id: 'a', type: 'agentMessage', text: 'Final answer' }]
  const { value, killed, messages } = await readPage(items)
  assert.equal(value.error, null)
  const result = value.result.thread.turns[0].items
  assert.equal(result[0].content[0].text, question)
  assert.equal(result.at(-1).text, 'Final answer')
  assert.ok(result.length <= 302)
  assert.ok(result[1].aggregatedOutput.length <= 6000)
  assert.equal(killed, true)
  assert.equal(messages[0].kind, 'child')
})

test('oversized history pages fail explicitly without sending a huge result to the main process', async () => {
  const { value, killed } = await readPage([{ id: 'large', type: 'agentMessage', text: 'Readable answer. '.repeat(350000) }])
  assert.equal(value.error, 'LOCAL_CODEX_DESKTOP_HISTORY_LIMIT')
  assert.equal(value.result, undefined)
  assert.equal(killed, true)
})
