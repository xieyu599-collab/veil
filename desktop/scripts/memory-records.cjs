const fs = require('node:fs')
const { parseArgs } = require('node:util')
const { MAX_ARCHIVE_BYTES, workspaceToRecords, encodeRecords, decodeRecords, recordsToMarkdown } = require('../src/workspace/memory-records.cjs')

function read(file) {
  if (!file || fs.statSync(file).size > MAX_ARCHIVE_BYTES) throw Error('MEMORY_INPUT_INVALID')
  return fs.readFileSync(file, 'utf8')
}
function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    workspace: { type: 'string' }, instance: { type: 'string' },
    group: { type: 'string', multiple: true }, input: { type: 'string' }, out: { type: 'string' },
  } })
  if (positionals.length !== 1 || !['export', 'validate', 'markdown'].includes(positionals[0])) {
    throw Error('Usage / 用法: export --workspace FILE --instance NAME --group ID [--group ID] --out FILE | validate --input FILE | markdown --input FILE --out FILE')
  }
  const command = positionals[0]
  let records
  if (command === 'export') {
    let state
    try { state = JSON.parse(read(values.workspace)) } catch { throw Error('MEMORY_INPUT_INVALID') }
    if (![1, 2, 3].includes(state.version)) throw Error('MEMORY_INPUT_INVALID')
    records = workspaceToRecords(state, { instanceId: values.instance, groupIds: values.group })
  } else records = decodeRecords(read(values.input))
  if (command !== 'validate') {
    if (!values.out) throw Error('MEMORY_OUTPUT_REQUIRED')
    fs.writeFileSync(values.out, command === 'markdown' ? recordsToMarkdown(records) : encodeRecords(records),
      { flag: 'wx', mode: 0o600 })
  }
  process.stdout.write(JSON.stringify({ status: 'ok', records: records.length }) + '\n')
}
try { main() } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
