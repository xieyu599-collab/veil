const { test } = require('node:test')
const assert = require('node:assert/strict')
const { bounds, localUrl } = require('../../src/shell/harness-native-view.cjs')
const { HarnessNativeView } = require('../../src/shell/harness-native-view.cjs')
const { EventEmitter } = require('node:events')

function fixture({ load, style, paint, ensure, cookie } = {}) {
  const calls = { probes: 0, cookies: 0, cookieWrites: 0, loads: 0, views: 0, bounds: [], visible: [], order: [] }
  let url = '', closed = false, attached = false, settings, cleanup, completed
  const contents = new EventEmitter()
  Object.assign(contents, {
    id: 12,
    session: {
      setPermissionRequestHandler(handler) { calls.permissionRequest = handler },
      setPermissionCheckHandler(handler) { calls.permissionCheck = handler },
      cookies: { async set(value) { calls.cookieWrites++; assert.equal(value.httpOnly, true) } },
      webRequest: { onCompleted(_filter, handler) { completed = handler } },
    },
    setWindowOpenHandler(handler) { calls.openWindow = handler },
    getURL: () => url, isDestroyed: () => closed, close() { closed = true }, setBackgroundThrottling() {},
    async loadURL(value) {
      calls.loads++; calls.order.push('load'); url = value
      contents.emit('did-start-loading')
      const status = await load?.(calls.loads) ?? 200
      contents.emit('did-navigate', null, value, status)
      contents.emit('did-finish-load')
    },
    async insertCSS() { calls.order.push('theme'); await style?.() },
    async executeJavaScript() { calls.order.push('paint'); await paint?.() },
  })
  class View {
    constructor(options) { calls.views++; settings = options; this.webContents = contents }
    setBackgroundColor(value) { assert.equal(value, '#00000000') }
    setBounds(value) { calls.bounds.push(value) }
    setVisible(value) { calls.visible.push(value); if (value) calls.order.push('show') }
  }
  const win = { isDestroyed: () => false, getContentSize: () => [800, 600], once(_event, handler) { cleanup = handler },
    contentView: { addChildView() { attached = true }, removeChildView() { attached = false } } }
  const native = new HarnessNativeView({ WebContentsView: View, getWindow: () => win,
    launcher: { async ensure() { calls.probes++; await ensure?.() } },
    getHarness: () => ({ async browserCookie() { calls.cookies++; await cookie?.(); return 'session=test' } }) })
  return { native, contents, calls, win, close: () => cleanup(), completed: value => completed(value),
    get attached() { return attached }, get settings() { return settings } }
}

const rect = { x: 0, y: 50, width: 800, height: 550 }
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

test('native history polling starts once, retries failures, and stops on hide or close', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = fixture()
  let calls = 0
  f.native.getHarness = () => ({ browserCookie: async () => 'session=test',
    syncNativeHistory: async () => { if (++calls === 1) throw new Error('temporarily offline') } })
  await f.native.show(rect); await tick()
  assert.equal(calls, 1)
  await f.native.show(rect)
  t.mock.timers.tick(5000); await tick()
  assert.equal(calls, 2)
  f.native.hide(); await tick()
  assert.equal(calls, 3, 'leaving the native page performs a final pass')
  t.mock.timers.tick(15000); await tick()
  assert.equal(calls, 3)
  await f.native.show(rect); await tick()
  assert.equal(calls, 4)
  f.close()
  t.mock.timers.tick(15000); await tick()
  assert.equal(calls, 4)
})

test('native view uses browser authentication without sharing the co-worker preload', async () => {
  const f = fixture(), { native } = f
  await native.show(rect)
  assert.equal(f.attached, true)
  assert.equal(require('node:path').basename(f.settings.webPreferences.preload), 'harness-workspace-preload.cjs')
  assert.equal(f.settings.webPreferences.partition, 'persist:harness-native-workspace')
  assert.equal(f.settings.webPreferences.nodeIntegration, false)
  assert.equal(f.settings.webPreferences.sandbox, true)
  assert.deepEqual(f.calls.openWindow({ url: 'https://example.com' }), { action: 'deny' })
  native.hide(); assert.equal(f.attached, false)
  await native.show(rect)
  assert.equal(f.attached, true)
  assert.equal(f.calls.views, 1)
  assert.equal(f.calls.loads, 1, 'returning to Harness preserves the document, draft and scroll')
  assert.equal(f.calls.probes, 1, 'warm returns do not wait for server probes')
  assert.equal(f.calls.cookies, 1, 'warm returns do not read authentication logs again')
  assert.equal(f.calls.cookieWrites, 1)
  f.close(); assert.equal(f.contents.isDestroyed(), true)
})

test('clipboard writes are limited to the attached local main frame, with reads and all other permissions denied', async () => {
  const f = fixture()
  await f.native.show(rect)
  const origin = 'http://127.0.0.1:18123'
  const details = { isMainFrame: true, requestingUrl: origin + '/' }
  const check = (contents = f.contents, permission = 'clipboard-sanitized-write', from = origin, frame = details) => f.calls.permissionCheck(contents, permission, from, frame)
  const request = (contents = f.contents, permission = 'clipboard-sanitized-write', frame = details) => {
    let result; f.calls.permissionRequest(contents, permission, value => { result = value }, frame); return result
  }
  assert.equal(check(), true)
  assert.equal(request(), true)
  for (const permission of ['clipboard-read', 'deprecated-sync-clipboard-read', 'media', 'fileSystem', 'unknown']) {
    assert.equal(check(f.contents, permission), false)
    assert.equal(request(f.contents, permission), false)
  }
  for (const frame of [undefined, {}, { ...details, isMainFrame: false }, { ...details, requestingUrl: 'https://example.com' }]) {
    assert.equal(f.calls.permissionCheck(f.contents, 'clipboard-sanitized-write', origin, frame), false)
    assert.equal(request(f.contents, 'clipboard-sanitized-write', frame || {}), false)
  }
  assert.equal(check(null), false)
  assert.equal(request({}), false)
  assert.equal(check(f.contents, 'clipboard-sanitized-write', 'https://example.com'), false)
  f.native.hide(); assert.equal(check(), false); assert.equal(request(), false)
  await f.native.show(rect)
  f.native.view = { webContents: f.contents }
  assert.equal(check(), false, 'a superseded view cannot reuse the permission handlers')
})

test('keeps the initial document hidden until both its theme and first paint are ready', async () => {
  const styled = deferred(), painted = deferred()
  const f = fixture({ style: () => styled.promise, paint: () => painted.promise })
  const pending = f.native.show(rect)
  await tick()
  assert.equal(f.attached, false)
  assert.equal(f.calls.visible.includes(true), false)
  styled.resolve(); await tick()
  assert.equal(f.attached, false)
  painted.resolve(); await pending
  assert.equal(f.attached, true)
  assert.deepEqual(f.calls.order, ['load', 'theme', 'paint', 'show'])
})

test('concurrent opens prepare one document and only the latest request attaches it', async () => {
  const pendingCookie = deferred()
  const f = fixture({ cookie: () => pendingCookie.promise })
  const a = f.native.show(rect)
  await tick()
  const b = f.native.show({ ...rect, width: 600 })
  pendingCookie.resolve()
  assert.equal(await a, undefined)
  assert.deepEqual(await b, { ready: true })
  assert.equal(f.calls.cookies, 1)
  assert.equal(f.calls.probes, 1)
  assert.equal(f.calls.views, 1)
  assert.deepEqual(f.calls.bounds.at(-1), { ...rect, width: 600 })
})

test('leaving during authentication or paint never attaches a stale workspace', async () => {
  for (const stage of ['cookie', 'paint']) {
    const gate = deferred()
    const f = fixture({ [stage]: () => gate.promise })
    const pending = f.native.show(rect)
    await tick(); f.native.hide(); gate.resolve()
    assert.equal(await pending, undefined)
    assert.equal(f.attached, false)
    await f.native.show(rect)
    assert.equal(f.attached, true)
    assert.equal(f.calls.loads, 1)
  }
})

test('a failed load remains retryable instead of treating its nonempty URL as ready', async () => {
  let fail = true
  const f = fixture({ load: () => { if (fail) throw Error('offline') } })
  await assert.rejects(f.native.show(rect), /HARNESS_LOAD_FAILED/)
  assert.equal(f.attached, false)
  fail = false
  assert.deepEqual(await f.native.show(rect), { ready: true })
  assert.equal(f.calls.loads, 2)
})

test('rejected document logins refresh once and persistent rejection stays hidden', async () => {
  for (const status of [401, 403]) {
    const f = fixture({ load: count => count === 1 ? status : 200 })
    await f.native.show(rect)
    assert.equal(f.calls.cookies, 2)
    assert.equal(f.calls.loads, 2)
    assert.equal(f.attached, true)
    const rejected = fixture({ load: () => status })
    await assert.rejects(rejected.native.show(rect), /HARNESS_LOAD_FAILED/)
    assert.equal(rejected.calls.loads, 2)
    assert.equal(rejected.attached, false)
  }
})

test('renderer failures and expired local sessions invalidate only the retained document', async () => {
  const f = fixture()
  await f.native.show(rect)
  f.native.hide()
  f.completed({ webContentsId: 999, statusCode: 401 })
  await f.native.show(rect)
  assert.equal(f.calls.loads, 1, 'other web contents cannot invalidate this document')
  f.completed({ webContentsId: f.contents.id, statusCode: 401 })
  await f.native.show(rect)
  assert.equal(f.calls.loads, 2)
  f.contents.emit('render-process-gone')
  await f.native.show(rect)
  assert.equal(f.calls.loads, 3)
  assert.equal(f.calls.views, 1)
})

test('duplicate clipped sizes do not trigger native relayout', async () => {
  const f = fixture()
  await f.native.show(rect)
  f.native.resize({ ...rect, width: 900 })
  f.native.resize({ ...rect, x: 0.1 })
  assert.equal(f.calls.bounds.length, 1)
  f.native.resize({ ...rect, width: 601 })
  assert.equal(f.calls.bounds.length, 2)
})
test('native Harness navigation stays on the fixed local origin', () => {
  assert.equal(localUrl('http://127.0.0.1:18123/'), true)
  for (const value of ['https://example.com', 'file:///C:/secret', 'http://127.0.0.1:18124', 'http://user:pass@127.0.0.1:18123']) assert.equal(localUrl(value), false)
})
test('native Harness bounds are finite and clipped to the host', () => {
  assert.deepEqual(bounds({x:-10,y:20,width:999,height:999}, [800,600]), {x:0,y:20,width:800,height:580})
  assert.throws(() => bounds({x:NaN,y:0,width:1,height:1}, [800,600]))
})

function captureHarness({ capture, url = 'http://127.0.0.1:18123/' } = {}) {
  const native = new HarnessNativeView({ getWindow: () => ({ contentView: { removeChildView() {} } }) })
  native.attached = true
  native.view = { webContents: { getURL: () => url, isDestroyed: () => false, capturePage: capture } }
  return native
}

test('suspension captures only the current local page, bounds the preview, and keeps the view alive', async () => {
  let resized
  const data = 'data:image/png;base64,AQID'
  const image = { isEmpty: () => false, getSize: () => ({ width: 4000, height: 2000 }),
    resize: size => { resized = size; return { toDataURL: () => data } } }
  const native = captureHarness({ capture: async () => image })
  const view = native.view
  assert.deepEqual(await native.suspend(), { previewDataUrl: data })
  assert.deepEqual(resized, { width: 1600, height: 800 })
  assert.equal(native.attached, false)
  assert.equal(native.view, view, 'the original document is retained, not closed or reloaded')
})

test('capture failures and non-local pages still hide without returning page data', async () => {
  let captures = 0
  const capture = async () => { captures++; throw Error('capture failed') }
  for (const url of ['http://127.0.0.1:18123/', 'https://example.com/']) {
    const native = captureHarness({ capture, url })
    assert.deepEqual(await native.suspend(), { previewDataUrl: '' })
    assert.equal(native.attached, false)
  }
  assert.equal(captures, 1)
})

test('a stale capture cannot detach a resumed page', async () => {
  let finish
  const native = captureHarness({ capture: () => new Promise(resolve => { finish = resolve }) })
  const pending = native.suspend()
  native.generation++
  finish({ isEmpty: () => false })
  assert.deepEqual(await pending, { previewDataUrl: '' })
  assert.equal(native.attached, true)
})

test('oversized or non-PNG capture data is not exposed', async () => {
  for (const data of ['file:///secret', 'data:image/png;base64,' + 'x'.repeat(8 * 1024 * 1024)]) {
    const native = captureHarness({ capture: async () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toDataURL: () => data }) })
    assert.deepEqual(await native.suspend(), { previewDataUrl: '' })
    assert.equal(native.attached, false)
  }
})

test('native quotations append bounded plain text only to an attached local composer', async () => {
  const scripts = [], inserted = []
  let url = 'http://127.0.0.1:18123/', destroyed = false, result = { hasText: true }
  const contents = { getURL: () => url, isDestroyed: () => destroyed,
    async executeJavaScript(script) { scripts.push(script); return result },
    async insertText(text) { inserted.push(text) } }
  const native = new HarnessNativeView({})
  native.view = { webContents: contents }; native.attached = true
  const quote = 'Codex:\n> Keep `literal` ${text} <html> intact'
  assert.equal(await native.appendQuote(quote), true)
  assert.deepEqual(inserted, ['\n\n' + quote])
  assert.ok(scripts[0].includes('[data-composer-seat]'))
  assert.ok(scripts[0].includes('setSelectionRange(editor.value.length, editor.value.length)'))
  assert.ok(!scripts[0].includes(quote), 'user content never enters a script')
  result = { hasText: false }; await native.appendQuote(quote)
  assert.equal(inserted[1], quote)
  result = null
  await assert.rejects(native.appendQuote(quote), /HARNESS_QUOTE_UNAVAILABLE/)
  for (const invalid of ['', 123, 'x'.repeat(140001)]) await assert.rejects(native.appendQuote(invalid), /INPUT_INVALID/)
  const calls = scripts.length
  native.attached = false
  await assert.rejects(native.appendQuote(quote), /HARNESS_QUOTE_UNAVAILABLE/)
  assert.equal(await native.selectedText(), '')
  native.attached = true; url = 'https://example.com/'
  await assert.rejects(native.appendQuote(quote), /HARNESS_QUOTE_UNAVAILABLE/)
  url = 'http://127.0.0.1:18123/'; destroyed = true
  await assert.rejects(native.appendQuote(quote), /HARNESS_QUOTE_UNAVAILABLE/)
  assert.equal(scripts.length, calls)
  destroyed = false; result = 'a'.repeat(17000)
  assert.equal((await native.selectedText()).length, 16000)
  assert.equal(inserted.length, 2)
})
