const test = require('node:test')
const assert = require('node:assert/strict')
const { createRuntimeEventEmitter } = require('../../../src/agents/cli/cli-runtime-event-sanitizer.cjs')
const { codexRuntimeEvents, claudeQwenRuntimeEvents, createClaudeQwenRuntimeState, acpRuntimeEvents, createAcpRuntimeState } = require('../../../src/agents/cli/cli-runtime-event-mappers.cjs')
const { RunHarness } = require('../../../src/runs/run-harness.cjs')
const { normalizeTraceCapsule } = require('../../../src/runs/run-harness-normalization.cjs')

test('public tool transcripts keep commands and bounded output through live events and saved traces', () => {
  const events = []
  const emitter = createRuntimeEventEmitter({ workdir: 'E:\\project', onEvent: event => events.push(event) }, { API_KEY: 'configured-secret-value' })
  const command = '"C:\\PowerShell\\pwsh.exe" -NoProfile -Command "Get-Content E:\\project\\src\\app.js"'
  for (const type of ['item.started', 'item.completed']) {
    for (const event of codexRuntimeEvents({ type, item: { id: 'read-1', type: 'command_execution', command,
      status: type === 'item.started' ? 'in_progress' : 'completed', exit_code: 0,
      aggregated_output: 'const ready = true;\nAPI_KEY=configured-secret-value\nE:\\outside\\secret.txt\n' + 'x'.repeat(6000) } })) emitter.emit(event)
  }
  assert.match(events[0].summary, /Get-Content src\\app.js/)
  assert.match(events[1].detail, /const ready = true;/)
  assert.match(events[1].detail, /\[…\]$/)
  assert(events[1].detail.length <= 4008)
  assert.doesNotMatch(JSON.stringify(events), /configured-secret-value|PowerShell|outside|secret\.txt|E:\\\\project/)
  const harness = new RunHarness({ runId: 'transcript', groupId: 'group', threadRootId: 'question', targetKinds: ['codex'] })
  harness.beginAgent('codex', 1)
  for (const event of events) harness.ingest('codex', 1, event)
  const capsule = harness.finishAgent('codex', 1, 'completed', 'Finished.').capsule
  const restored = normalizeTraceCapsule(JSON.parse(JSON.stringify(capsule)))
  assert.match(restored.steps[0].detail, /const ready = true;/)
  assert.match(restored.steps[0].summary, /Get-Content/)
})

test('tool transcripts remove credentials before shortening and preserve safe output structures', () => {
  const events = []
  const emitter = createRuntimeEventEmitter({ workdir: '/work/project', onEvent: event => events.push(event) }, {})
  emitter.emit({ type: 'tool_result_summary', status: 'completed', summary: 'Bash: operation: curl --token arbitrary-token-value --password="a secret" https://user:pass@example.test',
    detail: 'sk-abcdefghijklmnopqrstuvwxyz\nAuthorization: Bearer long-secret\nexecutable_path="/work/project/bin/tool"\n/work/project/src/main.js\n/work/project/../private.txt' })
  assert.match(events[0].detail, /src\/main.js/)
  assert.doesNotMatch(JSON.stringify(events), /arbitrary-token-value|a secret|abcdefghijklmnopqrstuvwxyz|long-secret|user:pass|bin\/tool|private.txt/)
  emitter.emit({ type: 'tool_start', summary: 'Get-Content -Path src/app.js | Select-String -Pattern ready' })
  assert.match(events.at(-1).summary, /-Path src\/app.js .* -Pattern ready/)
  const state = createAcpRuntimeState()
  const records = acpRuntimeEvents({ sessionUpdate: 'tool_call_update', toolCallId: 'read', kind: 'read', status: 'completed', rawOutput: [
    { type: 'content', content: { type: 'text', text: 'Public file contents' } },
    { type: 'thinking', text: 'Never publish private thoughts' },
  ] }, state)
  assert.match(records.at(-1).detail, /Public file contents/)
  assert.doesNotMatch(records.at(-1).detail, /private thoughts/)
})

test('streamed tool arguments enrich the same lifecycle only once complete', () => {
  const state = createClaudeQwenRuntimeState()
  const record = event => ({ type: 'stream_event', event })
  claudeQwenRuntimeEvents(record({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'read', name: 'Read', input: {} } }), state)
  const first = claudeQwenRuntimeEvents(record({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":' } }), state)
  assert.doesNotMatch(first[0].summary || '', /file_path/)
  const complete = claudeQwenRuntimeEvents(record({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"src/app.js"}' } }), state)
  assert.equal(complete[0].id, 'read')
  assert.match(complete[0].summary, /src\/app.js/)
})
