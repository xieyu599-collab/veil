const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createMainFaultRecorder } = require('../../src/shell/main-diagnostics.cjs')

test('records faults with a broken parent console without reentering it or leaking credentials', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-diagnostics-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const original = console.error
  console.error = () => { throw Object.assign(Error('broken pipe'), { code: 'EPIPE' }) }
  try {
    const record = createMainFaultRecorder(() => root)
    assert.doesNotThrow(() => record('uncaughtException', Error('EPIPE token=private-value')))
    const text = fs.readFileSync(path.join(root, 'veil-diagnostics.log'), 'utf8')
    assert.match(text, /uncaughtException Error: EPIPE/)
    assert.doesNotMatch(text, /private-value/)
    assert.match(text, /redacted/)
  } finally { console.error = original }
})

test('rotates bounded private logs and ignores inaccessible storage', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-diagnostics-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'veil-diagnostics.log')
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 1))
  createMainFaultRecorder(() => root)('fault', 'y'.repeat(10000))
  assert.equal(fs.statSync(`${file}.1`).size, 1024 * 1024 + 1)
  assert.ok(fs.statSync(file).size < 4100)
  assert.doesNotThrow(() => createMainFaultRecorder(() => { throw Error('storage unavailable') })('fault', Error('test')))
})
