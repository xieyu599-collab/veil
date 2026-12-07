const test = require('node:test')
const assert = require('node:assert/strict')
const { HarnessNativeCopy } = require('../../src/shell/harness-native-copy.cjs')
const { markdownReport, MAX_REPORT_LENGTH } = require('../../src/shell/harness-report-copy.cjs')
const labels = require('../../src/shell/harness-copy-labels.json')

const target = { sessionId: 'session-00000000-0000-0000-0000-000000000001', turn: 7 }
const body = '# Report\r\n\r\n| Item | Status |\r\n| --- | --- |\r\n| Test | OK |\r\n\r\n```bash\r\n\tprintf "hello"\r\n  # indentation\r\n```\r\n'
const reply = 'Before\r\n```markdown\r\n' + body + '```\r\nAfter'

test('explicit report export removes only its outer Markdown envelope and preserves code, table, tabs and CRLF', () => {
  assert.equal(markdownReport(reply), body)
  assert.equal(markdownReport('````md\r\n' + body + '````'), body)
  assert.equal(markdownReport('~~~markdown\r\n' + body + '~~~'), body)
  assert.equal(markdownReport('```markdown\n# Report\n```\nhttps://example.invalid/\n```\n## Steps\n```bash\nprintf ok\n```\n```'), '# Report\n```\nhttps://example.invalid/\n```\n## Steps\n```bash\nprintf ok\n```\n')
})

test('incomplete, ambiguous, oversized and ordinary code outputs are not guessed into reports', () => {
  for (const value of [null, {}, '', body, '```js\n# not Markdown\n```',
    '```markdown\nplain code\n```', '```markdown\n# Report\n',
    '```markdown\n# Report\n```bash\necho ok\n```', reply + '\n```md\n# Second\n```',
    'x'.repeat(MAX_REPORT_LENGTH + 1), '\n'.repeat(20001)]) assert.equal(markdownReport(value), null)
})

function fixture() {
  const writes = [], menus = [], errors = [], scripts = [], reads = []
  let attached = true, descriptor = target, replies = [reply], visible = [target.sessionId], lang = 'zh-CN'
  const contents = { async executeJavaScript(script) { scripts.push(script); return script.includes('elementFromPoint') ? descriptor : visible }, copy() { writes.push('selection') } }
  const win = { isDestroyed: () => false, webContents: { async executeJavaScript(script) { assert.equal(script, 'document.documentElement.lang'); return lang } } }
  const menu = new HarnessNativeCopy({ getContents: () => { if (!attached) throw Error('hidden'); return contents },
    getWindow: () => win, getHarness: () => ({ async readCopyableTurn(value) { reads.push(value); return typeof replies === 'function' ? replies() : replies } }),
    Menu: { buildFromTemplate(items) { menus.push(items); return { popup({ window }) { assert.equal(window, win) } } } },
    clipboard: { async writeText(value) { writes.push(value) } }, dialog: { async showMessageBox(_window, value) { errors.push(value) } } })
  return { menu, contents, writes, menus, errors, scripts, reads,
    set attached(value) { attached = value }, set descriptor(value) { descriptor = value }, set replies(value) { replies = value },
    set visible(value) { visible = value }, set lang(value) { lang = value } }
}
const params = { x: 40, y: 80, isEditable: false }

test('native menu uses current app translations, reads no transcript until clicked, and copies raw or one complete report', async () => {
  const f = fixture()
  await f.menu.show(f.contents, { ...params, selectionText: 'selected' })
  assert.equal(f.menus[0][0].label, labels.zh['harnessCopy.selection'])
  assert.deepEqual(f.reads, [])
  await f.menu.copy(f.contents, target, false, labels.zh)
  await f.menu.copy(f.contents, target, true, labels.zh)
  assert.deepEqual(f.writes, [reply, body])
  assert.deepEqual(f.reads, [target, target])
  assert.deepEqual(f.errors, [])
  f.lang = 'en-US'; await f.menu.show(f.contents, params)
  assert.equal(f.menus[1][0].label, labels.en['harnessCopy.turn'])
})

test('non-reply targets, invalid identities, editable fields and detached/other contents never open a menu', async () => {
  const f = fixture()
  for (const descriptor of [null, { ...target, sessionId: '../secret' }, { ...target, turn: -1 }, { ...target, turn: '7' }]) {
    f.descriptor = descriptor; await f.menu.show(f.contents, params)
  }
  f.descriptor = target
  await f.menu.show(f.contents, { ...params, isEditable: true })
  await f.menu.show(f.contents, { ...params, x: NaN })
  await f.menu.show({}, params)
  f.attached = false; await f.menu.show(f.contents, params)
  assert.deepEqual(f.menus, [])
  assert.deepEqual(f.reads, [])
})

test('ambiguous reports and read/write failures never replace the clipboard and explain the failure', async () => {
  const f = fixture()
  for (const replies of [[reply, reply], [body], () => { throw Error('private details') }]) {
    f.replies = replies
    await f.menu.copy(f.contents, target, true, labels.en)
  }
  f.replies = [reply]
  f.menu.clipboard.writeText = async () => { throw Error('private OS details') }
  await f.menu.copy(f.contents, target, false, labels.en)
  assert.deepEqual(f.writes, [])
  assert.equal(f.errors.length, 4)
  assert.equal(JSON.stringify(f.errors).includes('private'), false)
})

test('leaving the native workspace or switching sessions during a read cancels its clipboard write', async () => {
  for (const hide of [false, true]) {
    const f = fixture(); let finish
    f.replies = () => new Promise(resolve => { finish = resolve })
    const pending = f.menu.copy(f.contents, target, false, labels.en)
    if (hide) f.attached = false
    else f.visible = ['session-00000000-0000-0000-0000-000000000002']
    finish([reply]); await pending
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.errors, [])
  }
})

test('the most recent copy wins when native history reads finish out of order', async () => {
  const f = fixture(), pendingReads = []
  f.replies = () => new Promise(resolve => pendingReads.push(resolve))
  const older = f.menu.copy(f.contents, target, false, labels.en)
  const newer = f.menu.copy(f.contents, target, true, labels.en)
  pendingReads[1]([reply]); await newer
  pendingReads[0]([reply]); await older
  assert.deepEqual(f.writes, [body])
})
