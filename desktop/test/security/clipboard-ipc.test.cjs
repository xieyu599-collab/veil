const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
const { registerClipboardIpc, MAX_CLIPBOARD_TEXT_LENGTH } = require('../../src/shell/clipboard-ipc.cjs')

function fixture() {
  let handler, finish, shutdown = false
  const writes = []
  const frontendPath = path.resolve('frontend/dist/index.html')
  const windows = [0, 1].map(id => ({ isDestroyed: () => false,
    webContents: { mainFrame: { processId: id + 1, routingId: 1, url: pathToFileURL(frontendPath).href + (id ? '#/consult' : '') } } }))
  registerClipboardIpc({ ipcMain: { handle: (channel, callback) => { assert.equal(channel, 'local-clipboard:write-text'); handler = callback } },
    clipboard: { writeText: text => { writes.push(text); return new Promise(resolve => { finish = resolve }) } },
    getWindows: () => windows, frontendPath, isShuttingDown: () => shutdown })
  const event = index => ({ sender: windows[index].webContents, senderFrame: { ...windows[index].webContents.mainFrame } })
  return { windows, writes, event, invoke: (...args) => handler(...args), finish: () => finish(), shutdown: () => { shutdown = true } }
}

test('main and consultation windows copy exact text and acknowledge only after native completion', async () => {
  const f = fixture()
  for (const index of [0, 1]) {
    let acknowledged = false
    const pending = f.invoke(f.event(index), '中文\n  code\t😀\n').then(value => { acknowledged = value })
    await Promise.resolve()
    assert.equal(acknowledged, false)
    f.finish(); await pending
    assert.equal(acknowledged, true)
  }
  assert.deepEqual(f.writes, ['中文\n  code\t😀\n', '中文\n  code\t😀\n'])
})

test('rejects remote, subframe, unregistered and destroyed renderers without touching clipboard', async () => {
  const f = fixture()
  const event = f.event(0)
  for (const input of [
    { ...event, senderFrame: { ...event.senderFrame, url: 'https://example.com/' } },
    { ...event, senderFrame: { ...event.senderFrame, routingId: 99 } },
    { ...event, sender: { mainFrame: event.senderFrame } },
    { ...event, senderFrame: { ...event.senderFrame, url: pathToFileURL(path.resolve('other.html')).href } },
  ]) await assert.rejects(f.invoke(input, 'text'), /DESKTOP_CLIENT_ACCESS_DENIED/)
  f.windows[0].isDestroyed = () => true
  await assert.rejects(f.invoke(event, 'text'), /DESKTOP_CLIENT_ACCESS_DENIED/)
  assert.equal(f.writes.length, 0)
})

test('validates types, text bounds, argument count and shutdown before writing', async () => {
  const f = fixture()
  for (const input of [null, {}, ['text'], 42, 'x'.repeat(MAX_CLIPBOARD_TEXT_LENGTH + 1)]) {
    await assert.rejects(f.invoke(f.event(0), input), /LOCAL_CLIPBOARD_TEXT_INVALID/)
  }
  await assert.rejects(f.invoke(f.event(0)), /LOCAL_CLIPBOARD_TEXT_INVALID/)
  await assert.rejects(f.invoke(f.event(0), 'text', 'extra'), /LOCAL_CLIPBOARD_TEXT_INVALID/)
  f.shutdown()
  await assert.rejects(f.invoke(f.event(0), 'text'), /DESKTOP_CLIENT_SHUTTING_DOWN/)
  assert.equal(f.writes.length, 0)
})

test('native errors become stable failures without returning internal details', async () => {
  let handler
  const frontendPath = path.resolve('index.html')
  const win = { isDestroyed: () => false, webContents: { mainFrame: { processId: 1, routingId: 1, url: pathToFileURL(frontendPath).href } } }
  registerClipboardIpc({ ipcMain: { handle: (_, callback) => { handler = callback } },
    clipboard: { writeText: async () => { throw new Error('private OS details') } }, getWindows: () => [win], frontendPath, isShuttingDown: () => false })
  await assert.rejects(handler({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'text'), { message: 'LOCAL_CLIPBOARD_WRITE_FAILED' })
})
