const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { workspaceToRecords, encodeRecords, decodeRecords, recordsToMarkdown } = require('../../src/workspace/memory-records.cjs')

const state = { version: 3, groups: [{ id: 'arm', name: '机械臂' }, { id: 'private', name: 'Private' }], messages: [
  { id: 'question', groupId: 'arm', role: 'user', content: '机械臂使用 ESP32。password=do-not-export', createdAt: '2026-11-30T09:00:00+08:00' },
  { id: 'answer', groupId: 'arm', role: 'agent', agentKind: 'codex', content: 'STM32 还是备选。\n```\n不执行代码\n```', createdAt: 'unknown' },
  { id: 'unrelated', groupId: 'private', role: 'user', content: 'Private history' },
  { id: 'event', groupId: 'arm', role: 'system', content: 'Runtime diagnostic' },
] }
const options = { instanceId: 'desktop-owner', groupIds: ['arm'] }

test('exports selected text with stable provenance and round-trips without promoting assistant claims', () => {
  const records = workspaceToRecords(state, options)
  assert.equal(records.length, 2)
  assert.equal(records[0].occurredAt, '2026-11-30T01:00:00.000Z')
  assert.equal(records[1].occurredAt, null)
  assert.equal(workspaceToRecords({ ...state, messages: [{ ...state.messages[0], createdAt: '2026-02-30T09:00:00Z' }] }, options)[0].occurredAt, null)
  assert.equal(records[1].role, 'assistant')
  assert.deepEqual(decodeRecords(encodeRecords(records)), records)
  assert.deepEqual(decodeRecords('\uFEFF' + encodeRecords(records).replaceAll('\n', '\r\n')), records)
  assert.ok(!encodeRecords(records).includes('do-not-export'))
  assert.ok(!encodeRecords(records).includes('Private history'))
  assert.deepEqual(records[0].transformations, ['secrets-redacted'])
  assert.equal(workspaceToRecords(state, options)[0].id, records[0].id)
  assert.notEqual(workspaceToRecords(state, { ...options, instanceId: 'another-profile' })[0].id, records[0].id)
  assert.throws(() => workspaceToRecords(state, { ...options, groupIds: [] }), /SCOPE_INVALID/)
})

test('rejects changed content, unsupported versions, unknown fields and conflicting identities', () => {
  const [record] = workspaceToRecords(state, options)
  for (const changed of [{ ...record, version: 2 }, { ...record, content: 'tampered' },
    { ...record, metadata: { token: 'extra' } }, { ...record, source: { ...record.source, messageId: 'forged' } }]) {
    assert.throws(() => decodeRecords(JSON.stringify(changed)), /RECORD_INVALID/)
  }
  assert.equal(decodeRecords(encodeRecords([record, record])).length, 1)
  const content = 'New STM32 decision'
  const updated = { ...record, content, contentHash: createHash('sha256').update(content).digest('hex') }
  assert.throws(() => decodeRecords(encodeRecords([record, updated])), /RECORD_CONFLICT/)
  const secret = 'token=plaintext-secret'
  assert.throws(() => decodeRecords(JSON.stringify({ ...record, content: secret,
    contentHash: createHash('sha256').update(secret).digest('hex') })), /REDACTION_REQUIRED/)
  const malformed = '\uD800'
  assert.throws(() => decodeRecords(JSON.stringify({ ...record, content: malformed,
    contentHash: createHash('sha256').update(malformed).digest('hex') })), /RECORD_INVALID/)
})

test('omits quoted history outside the export scope and preserves code fences as literal archive text', () => {
  const copy = { ...state, messages: [{ id: 'copy', groupId: 'arm', role: 'user',
    content: 'Continue\n\n<veil-history-context>\nHidden history\n[{"text":"unselected secret"}]\n</veil-history-context>' }] }
  const [record] = workspaceToRecords(copy, options)
  assert.equal(record.content, 'Continue')
  assert.deepEqual(record.transformations, ['history-attachment-omitted'])
  const markdown = recordsToMarkdown(workspaceToRecords(state, options))
  assert.match(markdown, /````text/)
  assert.match(markdown, /不执行代码/)
  assert.doesNotMatch(markdown, /do-not-export|unselected secret/)
})

test('CLI exports and validates archives while preserving existing output files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-records-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const input = path.join(root, 'workspace.json'), output = path.join(root, 'archive.jsonl')
  fs.writeFileSync(input, JSON.stringify(state))
  const cli = path.resolve(__dirname, '../../scripts/memory-records.cjs')
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(run(['export', '--workspace', input, '--instance', options.instanceId, '--group', 'arm', '--out', output]).status, 0)
  assert.equal(run(['validate', '--input', output]).status, 0)
  const before = fs.readFileSync(output, 'utf8')
  assert.equal(run(['export', '--workspace', input, '--instance', options.instanceId, '--group', 'arm', '--out', output]).status, 1)
  assert.equal(fs.readFileSync(output, 'utf8'), before)
  fs.writeFileSync(input, 'invalid-json-secret-must-not-be-logged')
  const invalid = run(['export', '--workspace', input, '--instance', options.instanceId, '--group', 'arm', '--out', output])
  assert.equal(invalid.status, 1)
  assert.doesNotMatch(invalid.stderr, /invalid-json-secret/)
})
