const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const { installWorkspacePresentation } = require('../../src/shell/harness-workspace-preload.cjs')
const ID = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'
const KEY = 'veil.harness.workspace-presentation.v1'

function fixture({ raw, failWrite = false, delayed = false, origin, subframe = false } = {}) {
  let saved = raw, writes = 0, state = { items: [
    { workspaceId: 'a', title: 'A', path: 'E:/original', sessionIds: [ID] },
    { workspaceId: 'b', title: 'B', path: 'E:/other', sessionIds: [OTHER] },
  ], phase: 'ready', state: 'live', archivedSessionIds: [OTHER], pinnedSessionIds: [ID] }
  const regs = new Map(), queued = [], sourceListeners = new Set(), windowEvents = new Map(), documentEvents = new Map()
  const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useSyncExternalStore: (_subscribe, get) => get(), useCallback: fn => fn, useState: value => [value, () => {}] }
  const source = { getSnapshot: () => state, subscribe: fn => { sourceListeners.add(fn); return () => sourceListeners.delete(fn) } }
  const slots = {
    inject(name, factory) { if (delayed && name === 'sidebar.workspaces') queued.push(factory); else return factory() },
    register(definition, component) { regs.set(`${definition.name}:${definition.id || ''}`, { definition, component }); return () => {} },
  }
  const cleanups = []
  const ctx = { slots, get: key => key === 'workspaces' ? { list: source } : { list: { getSnapshot: () => ({ byId: { [ID]: { id: ID }, [OTHER]: { id: OTHER } } }) } },
    locale: { register: () => () => {} }, effect: fn => { cleanups.push(fn()) } }
  const primitives = Object.fromEntries(['MenuItemButton', 'IconFolderCloseRegular', 'Modal', 'Button'].map(key => [key, key]))
  const originalRegister = slots.register, originalInject = slots.inject
  let nativeStarts = 0
  const registration = { id: '@deepseek-ai/dsh-client-ui-workspace', factory: () => ({ inject: ['slots'], apply(context) {
    nativeStarts++
    context.slots.inject('sidebar.workspaces', () => context.slots.register({ name: 'sidebar.workspaces' }, 'NativeBrowser'))
  } }) }
  const window = { addEventListener: (name, fn) => windowEvents.set(name, fn), removeEventListener: name => windowEvents.delete(name) }
  window.top = subframe ? {} : window
  const document = { documentElement: { dataset: {} }, addEventListener: (name, fn) => documentEvents.set(name, fn), removeEventListener: name => documentEvents.delete(name) }
  const sandbox = vm.createContext({ window, document, location: { origin: origin || 'http://127.0.0.1:18123' },
    console, Element: class {}, localStorage: { getItem: () => saved, setItem: (key, value) => { assert.equal(key, KEY); if (failWrite) throw Error('quota'); saved = value; writes++ } } })
  vm.runInContext(`(${installWorkspacePresentation.toString()})()`, sandbox)
  const pendingQueue = []
  const facade = { pendingQueue, load(reg) { pendingQueue.push(reg) } }
  window.__ModuleLoader__ = facade
  facade.load(registration)
  const imported = []
  facade.load = reg => imported.push(reg)
  for (const reg of pendingQueue.splice(0)) facade.load(reg)
  imported[0].factory(key => key === 'react' ? React : primitives).apply(ctx)
  queued.forEach(fn => fn())
  assert.equal(slots.inject, originalInject)
  assert.equal(slots.register, originalRegister)
  const browser = () => regs.get('sidebar.workspaces:').component({ actions: { setGroupExpanded() {} }, open() { throw Error('must not open/reload conversations') } })
  const snapshot = () => browser().props.useWorkspaces(value => value)
  const menu = regs.get('sidebar.workspaces.session.menu.item:veil.move-workspace')
  const picker = regs.get('shell.overlay:veil.move-workspace')
  const buttons = node => !node || typeof node !== 'object' ? [] : [
    ...(node.type === 'button' ? [node] : []), ...(node.props?.children || []).flat(Infinity).flatMap(buttons),
  ]
  function move(target, sessionId = ID) {
    menu.component({ sessionId, displayTitle: 'Conversation', useMenuOpenState: () => [true, () => {}], t: key => key }).props.onSelect()
    const form = picker.component({ t: key => key })
    const modal = form.type(form.props)
    const index = snapshot().items.findIndex(item => item.workspaceId === target)
    buttons(modal)[target === '' ? snapshot().items.length : index].props.onClick()
  }
  return { move, snapshot, native: () => state, saved: () => saved, writes: () => writes, regs, nativeStarts: () => nativeStarts,
    update: next => { state = next; for (const fn of sourceListeners) fn() },
    cleanup: () => { for (const fn of cleanups) fn?.() }, sourceListeners, windowEvents, documentEvents }
}

test('native slots survive queue/live transition and delayed sidebar declarations', () => {
  for (const delayed of [false, true]) {
    const f = fixture({ delayed })
    assert.equal(f.nativeStarts(), 1)
    assert.equal(f.regs.size, 3)
    assert.equal(f.snapshot(), f.native(), 'no override adds no projection work')
  }
})

test('moving preserves authoritative paths, membership, pins and archive state', () => {
  const f = fixture(), original = structuredClone(f.native())
  f.move('b')
  assert.deepEqual(f.native(), original)
  const result = f.snapshot()
  assert.deepEqual(Array.from(result.items[0].sessionIds), [])
  assert.deepEqual(Array.from(result.items[1].sessionIds), [OTHER, ID])
  assert.equal(result.items[0].path, 'E:/original')
  assert.equal(result.items[1].path, 'E:/other')
  assert.equal(result.pinnedSessionIds, f.native().pinnedSessionIds)
  assert.equal(result.archivedSessionIds, f.native().archivedSessionIds)
  assert.equal(f.snapshot(), result, 'reads reuse the cached snapshot')
  assert.deepEqual(JSON.parse(f.saved()).moves, [[ID, 'b']])
})

test('saved presentation survives reinstall and does not duplicate session IDs', () => {
  const f = fixture(); f.move('b')
  const restored = fixture({ raw: f.saved() })
  restored.move('b')
  assert.equal(restored.writes(), 0, 'current target is a no-op')
  assert.deepEqual(Array.from(restored.snapshot().items[1].sessionIds), [OTHER, ID])
  restored.move('a')
  assert.deepEqual(JSON.parse(restored.saved()).moves, [], 'returning to native ownership removes the override')
})

test('ungrouping removes only presentation membership and restores naturally', () => {
  const f = fixture(); f.move('')
  assert.deepEqual(Array.from(f.snapshot().items[0].sessionIds), [])
  assert.deepEqual(f.native().items[0].sessionIds, [ID])
  f.move('a')
  assert.deepEqual(Array.from(f.snapshot().items[0].sessionIds), [ID])
})

test('failed local storage writes leave visible membership and saved grouping unchanged', () => {
  const f = fixture({ failWrite: true }), before = f.snapshot()
  f.move('b')
  assert.equal(f.snapshot(), before)
  assert.equal(f.saved(), undefined)
  assert.equal(f.writes(), 0)
})

test('missing sessions cannot be moved, and deleted workspaces fall back to native ownership', () => {
  const f = fixture()
  f.move('b', '33333333-3333-3333-3333-333333333333')
  assert.equal(f.writes(), 0)
  f.move('b')
  f.update({ ...f.native(), items: [f.native().items[0]] })
  assert.equal(f.snapshot(), f.native())
})

test('corrupt and invalid saved entries are ignored without breaking Harness boot', () => {
  for (const raw of ['{bad json', '{"version":9,"moves":[]}', JSON.stringify({ version: 1, moves: [['__proto__', 'b'], [ID, null]] })]) {
    const f = fixture({ raw })
    assert.equal(f.snapshot(), f.native())
    assert.equal(f.nativeStarts(), 1)
  }
})

test('native stream updates preserve overrides and disposal removes subscriptions', () => {
  const f = fixture(); f.move('b')
  f.update({ ...f.native(), items: f.native().items.map(item => ({ ...item, title: 'Renamed' })) })
  assert.equal(f.snapshot().items[1].title, 'Renamed')
  assert.deepEqual(Array.from(f.snapshot().items[1].sessionIds), [OTHER, ID])
  f.cleanup()
  assert.equal(f.sourceListeners.size, 0)
  assert.equal(f.windowEvents.size, 0)
  assert.equal(f.documentEvents.size, 0)
})

test('preload grants no IPC, filesystem or desktop bridge to the native page', () => {
  const source = fs.readFileSync(require.resolve('../../src/shell/harness-workspace-preload.cjs'), 'utf8')
  assert(!/ipcRenderer|exposeInMainWorld|node:fs|node:child_process|eval\(/.test(source))
  for (const [origin, subframe] of [['https://example.com', false], ['http://127.0.0.1:18123', true]]) {
    const window = {}; window.top = subframe ? {} : window
    vm.runInNewContext(`(${installWorkspacePresentation.toString()})()`, { window, location: { origin } })
    assert.equal(window.__veilWorkspacePresentationInstalled__, undefined)
  }
})
