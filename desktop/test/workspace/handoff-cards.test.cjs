const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { saveCard, listCards } = require('../../src/workspace/handoff-cards.cjs')

test('handoffs preserve confirmed revisions and reject unrelated sources', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-handoff-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const workspace = { storagePath: path.join(dir, 'workspace.json'), state: {
    groups: [{ id: 'a' }, { id: 'b' }], messages: [{ groupId: 'a', id: 'source', role: 'user', content: 'ESP32' }],
  } }
  const card = { groupId: 'a', title: 'Arm', revision: 0,
    entries: [{ kind: 'decision', sourceId: 'source', text: 'ESP32' }] }
  const saved = saveCard(workspace, card)
  assert.throws(() => saveCard(workspace, { ...saved, entries: [null] }), /INVALID_HANDOFF/)
  workspace.state.messages.push({ groupId: 'a', id: 'system', role: 'system', content: 'diagnostic' })
  assert.throws(() => saveCard(workspace, { ...saved,
    entries: [{ ...card.entries[0], sourceId: 'system' }] }), /INVALID_HANDOFF/)
  assert.throws(() => saveCard(workspace, { ...card, groupId: 'b' }), /INVALID_HANDOFF/)
  assert.throws(() => saveCard(workspace, card), /STALE_HANDOFF/)
  const updated = saveCard(workspace, { ...saved, entries: [{ ...saved.entries[0], text: 'STM32' }] })
  assert.equal(updated.revision, 2)
  assert.deepEqual(listCards(workspace), [updated])
})
