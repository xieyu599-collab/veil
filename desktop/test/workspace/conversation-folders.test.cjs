const test = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { ConversationFolders } = require('../../src/workspace/conversation-folders.cjs')
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-folders-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = { storagePath: path.join(root, 'workspace.json'),
    state: { groups: [{ id: 'a', conversationType: 'direct', directAgentKind: 'codex', workdir: 'E:/original', allowWrite: false },
      { id: 'b', conversationType: 'direct', directAgentKind: 'deepseek-harness', harnessSessionId: 'native' }], messages: [{ content: 'original' }] },
    snapshot: () => ({ agents: [{ kind: 'codex' }, { kind: 'deepseek-harness' }] }), emitChanged() {} }
  return { workspace, root, service: new ConversationFolders(() => workspace) }
}
test('folder metadata survives restart and deletion preserves conversations, native links and permissions', t => {
  const { workspace, service } = fixture(t), before = JSON.stringify(workspace.state)
  assert.equal(service.get().folders.length, 0)
  const folder = service.save({ agentKind: 'codex', name: ' Projects ' }).folders[0]
  service.move({ groupId: 'a', folderId: folder.id })
  service.save({ id: folder.id, collapsed: true })
  const restored = new ConversationFolders(() => workspace)
  assert.equal(restored.get().assignments.a, folder.id)
  assert.equal(restored.get().folders[0].collapsed, true)
  assert.equal(restored.save({ id: folder.id, name: 'Learning' }).folders[0].name, 'Learning')
  restored.remove(folder.id)
  assert.deepEqual(restored.get(), { version: 1, folders: [], assignments: {} })
  assert.equal(JSON.stringify(workspace.state), before)
})
test('folders reject cross-Agent moves, duplicate names, stale groups and invalid fields', t => {
  const { workspace, service } = fixture(t)
  const folder = service.save({ agentKind: 'codex', name: 'Projects' }).folders[0]
  assert.throws(() => service.move({ groupId: 'b', folderId: folder.id }), /INVALID/)
  assert.throws(() => service.save({ agentKind: 'codex', name: ' projects ' }), /DUPLICATE/)
  assert.doesNotThrow(() => service.save({ agentKind: 'deepseek-harness', name: 'Projects' }))
  for (const input of [{ agentKind: 'unknown', name: 'x' }, { name: 'x', path: 'E:/' }, { id: folder.id, collapsed: 'yes' },
    { id: folder.id, name: '   ' }, { id: folder.id, name: 'a\nb' }, { id: folder.id, name: 'x'.repeat(61) },
    { id: folder.id, agentKind: 'deepseek-harness' }]) assert.throws(() => service.save(input), /INVALID/)
  service.move({ groupId: 'a', folderId: folder.id }); service.move({ groupId: 'a', folderId: null })
  assert.deepEqual(service.get().assignments, {})
  service.move({ groupId: 'a', folderId: folder.id })
  workspace.state.groups = workspace.state.groups.filter(g => g.id !== 'a')
  assert.deepEqual(service.get().assignments, {})
  assert.throws(() => service.move({ groupId: 'a', folderId: folder.id }), /INVALID/)
})
test('corrupt classification is reported and never silently overwritten', t => {
  const { root, service } = fixture(t)
  service.save({ agentKind: 'codex', name: 'Projects' })
  const filename = path.join(root, 'veil-private/conversation-folders.json')
  fs.writeFileSync(filename, '{broken')
  assert.throws(() => service.get(), /READ_FAILED/)
  assert.throws(() => service.save({ agentKind: 'codex', name: 'New' }), /READ_FAILED/)
  assert.equal(fs.readFileSync(filename, 'utf8'), '{broken')
})
