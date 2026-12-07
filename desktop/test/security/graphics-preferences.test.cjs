const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { applyGraphicsPreferences } = require('../../src/shell/graphics-preferences.cjs')

test('only an explicit local preference disables hardware acceleration', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-graphics-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  let calls = 0
  const app = { getPath: () => directory, disableHardwareAcceleration: () => { calls++ } }
  const file = path.join(directory, 'veil-graphics.json')
  assert.equal(applyGraphicsPreferences(app), false)
  for (const content of ['invalid JSON', '{"version":1,"hardwareAcceleration":true}', '{"version":1,"hardwareAcceleration":"false"}', ' '.repeat(1025)]) {
    fs.writeFileSync(file, content)
    assert.equal(applyGraphicsPreferences(app), false)
  }
  assert.equal(calls, 0)
  fs.writeFileSync(file, JSON.stringify({ version: 1, hardwareAcceleration: false }))
  assert.equal(applyGraphicsPreferences(app), true)
  assert.equal(calls, 1)
})
