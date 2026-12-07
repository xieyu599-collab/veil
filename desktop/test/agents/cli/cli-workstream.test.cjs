const test = require('node:test')
const assert = require('node:assert/strict')
const { codexRuntimeEvents, acpRuntimeEvents, createAcpRuntimeState, claudeQwenRuntimeEvents, createClaudeQwenRuntimeState } = require('../../../src/agents/cli/cli-runtime-event-mappers.cjs')
const { createRuntimeEventEmitter } = require('../../../src/agents/cli/cli-runtime-event-sanitizer.cjs')
const { traceCapsuleFromAgentRun } = require('../../../src/runs/run-harness-normalization.cjs')

test('keeps public progress separate from final output and private thought', () => {
  assert.equal(codexRuntimeEvents({ type: 'item.completed', item: { type: 'agent_message', phase: 'commentary', text: 'Checking' } })[0].type, 'commentary')
  assert.equal(codexRuntimeEvents({ type: 'item.completed', item: { type: 'agent_message', text: 'Answer' } })[0].type, 'answer_delta')
  const state = createAcpRuntimeState()
  acpRuntimeEvents({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking' } }, state)
  const tool = acpRuntimeEvents({ sessionUpdate: 'tool_call', toolCallId: 'one', title: 'Read', status: 'in_progress' }, state)
  assert.deepEqual(tool.map(item => item.type), ['commentary', 'tool_start'])
  assert.equal(tool[0].summary, 'Checking')
  const claude = createClaudeQwenRuntimeState()
  const thought = claudeQwenRuntimeEvents({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private thought' } } }, claude)
  assert.ok(!JSON.stringify(thought).includes('private thought'))
})

test('redacts complete progress before applying its display limit', () => {
  const events = []
  const emitter = createRuntimeEventEmitter({ onEvent: event => events.push(event) }, { API_KEY: 'sensitive-secret-value' })
  emitter.emit({ type: 'commentary', summary: `${'a'.repeat(1795)}sensitive-secret-value` })
  assert.ok(!JSON.stringify(events).includes('sensitive-secret-value'))
  assert.ok(!JSON.stringify(events).includes('sensitive-secret'))
})

test('complete assistant blocks are visible before terminal results without duplicating partial streams', () => {
  const state = createClaudeQwenRuntimeState()
  const message = { type: 'assistant', message: { id: 'message-one', content: [{ type: 'text', text: 'Checking the report.' }] } }
  assert.deepEqual(claudeQwenRuntimeEvents(message, state), [{ type: 'answer_delta', status: 'running', delta: 'Checking the report.' }])
  assert.deepEqual(claudeQwenRuntimeEvents(message, state), [])
  const next = createClaudeQwenRuntimeState()
  claudeQwenRuntimeEvents({ type: 'stream_event', event: { type: 'message_start', message: { id: 'message-one' } } }, next)
  const partial = claudeQwenRuntimeEvents({ type: 'stream_event', event: { type: 'content_block_delta', index: 0,
    delta: { type: 'text_delta', text: 'Checking the report.' } } }, next)
  assert.equal(partial[0].delta, 'Checking the report.')
  assert.deepEqual(claudeQwenRuntimeEvents(message, next), [])
})

test('retains ordered workstream steps alongside compact evidence', () => {
  const events = Array.from({ length: 15 }, (_, i) => ({ type: 'commentary', seq: i + 1, summary: `Step ${i + 1}` }))
  events[0] = { type: 'tool_result_summary', seq: 16, firstSeq: 1, title: 'Read' }
  const capsule = traceCapsuleFromAgentRun({ runId: 'run', agentRunId: 'agent', kind: 'codex', round: 1, events })
  assert.equal(capsule.events.length, 12)
  assert.equal(capsule.steps.length, 15)
  assert.equal(capsule.steps[0].title, 'Read')
})
