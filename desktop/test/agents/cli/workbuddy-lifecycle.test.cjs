const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const { runAgent } = require('../../../src/agents/cli/cli-adapters.cjs')
const { within } = require('../../support/cli-adapters-test-helpers.cjs')

function fixture(t, { closeOnKill = true, failTaskkill = false } = {}) {
  const controller = new AbortController()
  const child = new EventEmitter()
  Object.assign(child, { pid: 4321, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true })
  const calls = [], events = []
  const outcome = runAgent({ kind: 'workbuddy', executable: 'C:\\Tools\\codebuddy.exe' }, 'hello', 'C:\\work', {
    platform: 'win32', signal: controller.signal, onEvent: event => events.push(event),
    spawnFn(command, args, options) {
      calls.push({ command, args, options })
      if (calls.length === 1) return child
      const killer = new EventEmitter()
      killer.unref = () => {}
      setImmediate(() => {
        if (failTaskkill) killer.emit('error', new Error('taskkill failed'))
        if (closeOnKill) child.emit('close', 1)
      })
      return killer
    },
  }).then(value => ({ value }), error => ({ error }))
  t.after(async () => { controller.abort(); await within(outcome) })
  return { calls, child, events, outcome, controller }
}

function write(child, event) { child.stdout.write(JSON.stringify(event) + '\n') }

test('WorkBuddy final result terminates the full Windows process tree and keeps success', async t => {
  const { calls, child, events, outcome } = fixture(t)
  write(child, { type: 'system', subtype: 'init', session_id: 'native-session' })
  write(child, { type: 'result', result: 'Finished answer', session_id: 'native-session' })
  const result = await within(outcome)
  assert.equal(result.error, undefined)
  assert.equal(result.value.text, 'Finished answer')
  assert.equal(result.value.outcome, 'completed')
  assert.equal(result.value.sessionRef, 'native-session')
  assert.equal(calls[1].command, 'taskkill.exe')
  assert.deepEqual(calls[1].args, ['/PID', '4321', '/T', '/F'])
  assert.equal(calls[1].options.windowsHide, true)
  assert.deepEqual(events.filter(event => event.id === 'native-lifecycle').map(event => event.title), ['agent_ready', 'agent_result_received'])
  assert.ok(events.filter(event => event.id === 'native-lifecycle').every(event => event.status === 'completed'))
})

test('WorkBuddy terminal output settles within a bound even when close never arrives', async t => {
  const { child, outcome } = fixture(t, { closeOnKill: false, failTaskkill: true })
  write(child, { type: 'result', result: 'Reply retained despite an open pipe' })
  const result = await within(outcome, 4000)
  assert.equal(result.value?.outcome, 'completed')
  assert.equal(result.value?.text, 'Reply retained despite an open pipe')
  assert.equal(child.stdout.destroyed, true)
})

test('WorkBuddy native partial results remain partial during forced cleanup', async t => {
  const { child, outcome } = fixture(t, { closeOnKill: false })
  write(child, { type: 'result', is_error: true, subtype: 'error_during_execution', result: 'Native execution failed' })
  const result = await within(outcome, 4000)
  assert.equal(result.value?.outcome, 'partial')
})

test('WorkBuddy native errors without a reply still fail during forced cleanup', async t => {
  const { child, outcome } = fixture(t, { closeOnKill: false })
  write(child, { type: 'result', is_error: true, subtype: 'error_during_execution', errors: ['Native execution failed'] })
  const result = await within(outcome, 4000)
  assert.ok(result.error)
  assert.equal(result.value, undefined)
})

test('WorkBuddy cancellation after a terminal record still reports stopped', async t => {
  const { child, outcome, controller } = fixture(t)
  write(child, { type: 'result', result: 'Nearly finished' })
  controller.abort()
  const result = await within(outcome)
  assert.equal(result.error?.message, 'LOCAL_AGENT_EXECUTION_STOPPED')
})

test('WorkBuddy paragraphs and subagent results do not end the root invocation', async t => {
  const { calls, child, events, outcome, controller } = fixture(t)
  write(child, { type: 'assistant', message: { id: 'paragraph', content: [{ type: 'text', text: 'An intermediate paragraph' }] } })
  write(child, { type: 'result', parent_tool_use_id: 'subagent-1', result: 'A subagent answer' })
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(calls.length, 1)
  assert.equal(events.some(event => event.title === 'agent_result_received'), false)
  controller.abort()
  assert.equal((await within(outcome)).error?.message, 'LOCAL_AGENT_EXECUTION_STOPPED')
})
