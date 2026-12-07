const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { parseArgs } = require('node:util')
const fixture = require('../samples/memory-comparison/zh-cases.json')
const { workspaceToRecords, encodeRecords, decodeRecords, recordsToMarkdown } = require('../src/workspace/memory-records.cjs')
const { searchHistory } = require('../src/workspace/history-memory.cjs')

const { values } = parseArgs({ options: { out: { type: 'string' } } })
if (!values.out) throw Error('Usage / 用法: node desktop/scripts/compare-memory.cjs --out NEW_DIRECTORY')
const root = path.resolve(values.out)
fs.mkdirSync(root) // A fresh directory prevents mixing measurements from different runs.
const state = structuredClone(fixture.workspace)
const workspace = { state, storagePath: path.join(root, 'workspace.json') }
const records = workspaceToRecords(state, { instanceId: 'synthetic-comparison', groupIds: ['arm', 'private'] })
const write = (name, text) => fs.writeFileSync(path.join(root, name), text, { flag: 'wx', mode: 0o600 })
write('workspace.json', JSON.stringify(state, null, 2))
write('records.jsonl', encodeRecords(records))
write('archive.md', recordsToMarkdown(records))
write('cases.json', JSON.stringify(fixture, null, 2))

const cases = fixture.queries.map(input => {
  const started = performance.now()
  const hits = searchHistory(workspace, input).slice(0, 3)
  const ids = [...new Set(hits.map(hit => hit.messageId))]
  return { id: input.id, ids, passed: input.expectedMessageIds.length
    ? input.expectedMessageIds.some(id => ids.includes(id)) : ids.length === 0,
  elapsedMs: Math.round((performance.now() - started) * 100) / 100 }
})
state.messages.find(message => message.id === fixture.update.messageId).content = fixture.update.content
const updated = searchHistory(workspace, { groupIds: ['arm'], query: fixture.update.query })
state.messages = state.messages.filter(message => message.id !== fixture.delete.messageId)
const afterDelete = searchHistory(workspace, { groupIds: ['arm'], query: fixture.delete.query })
const result = { engine: 'Veil', mode: 'keyword/Chinese-bigram FTS5', cases,
  updatedSourceSearchable: updated.some(hit => hit.messageId === fixture.update.messageId),
  deletedSourceExcluded: !afterDelete.some(hit => hit.messageId === fixture.delete.messageId),
  roundTripPreserved: JSON.stringify(decodeRecords(encodeRecords(records))) === JSON.stringify(records),
  note: 'Retrieval-only synthetic smoke test. No generated answers or semantic-model quality score.' }
write('veil-results.json', JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2) + '\n')
