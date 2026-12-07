const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { captureWorkspaceChangeBaseline, captureWorkspaceChangeDescriptors } = require('../../src/workspace/workspace-change-capture.cjs')
const { revertWorkspaceChange, selectedPatch } = require('../../src/workspace/workspace-change-revert.cjs')

test('workspace diffs exclude application state, private directories and atomic-write temporary files', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-private-exclusion-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const state=path.join(root,'workspace.json'),privateRoot=path.join(root,'private-state')
  fs.mkdirSync(privateRoot)
  fs.writeFileSync(state,'before')
  fs.writeFileSync(path.join(root,'source.txt'),'before')
  const baseline=await captureWorkspaceChangeBaseline(root,{excludePaths:[state,privateRoot]})
  fs.writeFileSync(state,'after')
  fs.writeFileSync(path.join(root,'.workspace.json.123.random.tmp'),'private temporary data')
  fs.writeFileSync(path.join(privateRoot,'secret.txt'),'private data')
  fs.writeFileSync(path.join(root,'source.txt'),'after')
  const [change]=await captureWorkspaceChangeDescriptors(root,baseline)
  assert.match(change.content.toString(),/source.txt/)
  assert.doesNotMatch(change.content.toString(),/workspace.json|private-state|secret.txt|private data/)
})

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-undo-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', root], { windowsHide: true, stdio: 'ignore' })
  execFileSync('git', ['-C', root, 'config', 'core.autocrlf', 'false'], { windowsHide: true })
  return root
}

test('undo restores a turn baseline including earlier user edits and is safe to retry', async t => {
  const root = fixture(t)
  const filename = path.join(root, 'file.txt')
  fs.writeFileSync(filename, 'Earlier user edit\nBase\n')
  const before = await captureWorkspaceChangeBaseline(root)
  fs.writeFileSync(filename, 'Earlier user edit\nModel edit\n')
  const [artifact] = await captureWorkspaceChangeDescriptors(root, before)
  const request = { workdir: root, content: artifact.content.toString(), filename: 'file.txt' }
  await revertWorkspaceChange(request)
  assert.equal(fs.readFileSync(filename, 'utf8'), 'Earlier user edit\nBase\n')
  await revertWorkspaceChange(request)
  assert.equal(fs.readFileSync(filename, 'utf8'), 'Earlier user edit\nBase\n')
})

test('conflicting subsequent edits are retained', async t => {
  const root = fixture(t)
  const filename = path.join(root, 'file.txt')
  fs.writeFileSync(filename, 'Before\n')
  const baseline = await captureWorkspaceChangeBaseline(root)
  fs.writeFileSync(filename, 'Model\n')
  const [artifact] = await captureWorkspaceChangeDescriptors(root, baseline)
  fs.writeFileSync(filename, 'Later user edit\n')
  await assert.rejects(revertWorkspaceChange({ workdir: root, content: artifact.content.toString(), filename: 'file.txt' }), { message: 'LOCAL_CHANGE_CONFLICT' })
  assert.equal(fs.readFileSync(filename, 'utf8'), 'Later user edit\n')
})

test('undo works without a Git repository and isolates attribute filenames', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-undo-no-git-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const name of ['.gitattributes', '.empty-attributes', 'nested/file.txt']) {
    const filename = path.join(root, name)
    fs.mkdirSync(path.dirname(filename), { recursive: true })
    fs.writeFileSync(filename, 'Before\n')
    const baseline = await captureWorkspaceChangeBaseline(root)
    fs.writeFileSync(filename, 'After\n')
    const [artifact] = await captureWorkspaceChangeDescriptors(root, baseline)
    await revertWorkspaceChange({ workdir: root, content: artifact.content.toString(), filename: name })
    assert.equal(fs.readFileSync(filename, 'utf8'), 'Before\n')
  }
})

test('undo preserves saved bytes when native Git enables automatic CRLF conversion', async t => {
  const root = fixture(t)
  execFileSync('git', ['-C', root, 'config', 'core.autocrlf', 'true'], { windowsHide: true })
  fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt text eol=crlf\n')
  const filename = path.join(root, 'file.txt')
  fs.writeFileSync(filename, 'Before\n')
  const baseline = await captureWorkspaceChangeBaseline(root)
  fs.writeFileSync(filename, 'After\n')
  const [artifact] = await captureWorkspaceChangeDescriptors(root, baseline)
  await revertWorkspaceChange({ workdir: root, content: artifact.content.toString(), filename: 'file.txt' })
  assert.equal(fs.readFileSync(filename, 'utf8'), 'Before\n')
})

test('undo handles added and deleted files, including empty files', async t => {
  const root = fixture(t)
  for (const content of ['', 'Text\n']) {
    const filename = path.join(root, 'created.txt')
    const baseline = await captureWorkspaceChangeBaseline(root)
    fs.writeFileSync(filename, content)
    const [added] = await captureWorkspaceChangeDescriptors(root, baseline)
    await revertWorkspaceChange({ workdir: root, content: added.content.toString(), filename: 'created.txt' })
    assert.equal(fs.existsSync(filename), false)
    fs.writeFileSync(filename, content)
    const beforeDelete = await captureWorkspaceChangeBaseline(root)
    fs.unlinkSync(filename)
    const [deleted] = await captureWorkspaceChangeDescriptors(root, beforeDelete)
    await revertWorkspaceChange({ workdir: root, content: deleted.content.toString(), filename: 'created.txt' })
    assert.equal(fs.readFileSync(filename, 'utf8'), content)
    fs.unlinkSync(filename)
  }
})

test('undo preserves CRLF, missing final newlines and paths with spaces in nested projects', async t => {
  const repository = fixture(t)
  const root = path.join(repository, 'nested')
  fs.mkdirSync(root)
  for (const [before, after] of [['before\r\n\r\n', 'after\n\n'], ['before', 'after'], ['before\n', 'before']]) {
    const filename = path.join(root, 'with spaces.txt')
    fs.writeFileSync(filename, before)
    const baseline = await captureWorkspaceChangeBaseline(root)
    fs.writeFileSync(filename, after)
    const [artifact] = await captureWorkspaceChangeDescriptors(root, baseline)
    await revertWorkspaceChange({ workdir: root, content: artifact.content.toString(), filename: 'with spaces.txt' })
    assert.equal(fs.readFileSync(filename, 'utf8'), before)
  }
})

test('rejects traversal, metadata paths, symlinks and unauthorized changes', async t => {
  const root = fixture(t)
  for (const filename of ['../outside', '.git/config', '/absolute', 'C:/absolute', 'folder\\file']) {
    assert.throws(() => selectedPatch('', filename), { message: 'LOCAL_CHANGE_PATH_INVALID' })
  }
  fs.writeFileSync(path.join(root, 'file.txt'), 'Before\n')
  const baseline = await captureWorkspaceChangeBaseline(root)
  fs.writeFileSync(path.join(root, 'file.txt'), 'After\n')
  const [artifact] = await captureWorkspaceChangeDescriptors(root, baseline)
  await assert.rejects(revertWorkspaceChange({ workdir: root, content: artifact.content.toString(), filename: 'file.txt', authorize() { throw new Error('Write disabled') } }), { message: 'Write disabled' })
  assert.equal(fs.readFileSync(path.join(root, 'file.txt'), 'utf8'), 'After\n')
  fs.mkdirSync(path.join(root, 'actual'))
  fs.symlinkSync(path.join(root, 'actual'), path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const linked = 'diff --git a/linked/file.txt b/linked/file.txt\n--- a/linked/file.txt\n+++ b/linked/file.txt\n@@ -1 +1 @@\n-before\n+after\n'
  await assert.rejects(revertWorkspaceChange({ workdir: root, content: linked, filename: 'linked/file.txt' }), { message: 'LOCAL_CHANGE_PATH_INVALID' })
})
