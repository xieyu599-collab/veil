// This preload has no IPC or desktop API. It only extends the local Harness UI.
// Keep install self-contained: executeInMainWorld serializes this function.
function installWorkspacePresentation() {
  if (location.origin !== 'http://127.0.0.1:18123' || window !== window.top) return
  const marker = '__veilWorkspacePresentationInstalled__'
  if (window[marker]) return
  window[marker] = true
  const moduleId = '@deepseek-ai/dsh-client-ui-workspace'
  const storageKey = 'veil.harness.workspace-presentation.v1'
  const namespace = 'veil.workspace-move'
  const validSession = id => typeof id === 'string' && /^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
  const validTarget = id => typeof id === 'string' && id.length <= 256 && !/[\u0000-\u001f]/.test(id)
  const decode = raw => {
    try {
      if (!raw || raw.length > 2 * 1024 * 1024) return new Map()
      const saved = JSON.parse(raw)
      if (saved.version !== 1 || !Array.isArray(saved.moves) || saved.moves.length > 10000) return new Map()
      return new Map(saved.moves.filter(row => Array.isArray(row) && row.length === 2 && validSession(row[0]) && validTarget(row[1])))
    } catch { return new Map() }
  }
  const read = () => { try { return decode(localStorage.getItem(storageKey)) } catch { return new Map() } }
  let moves = read()
  const wrappedFactories = new WeakSet()

  function extend(ctx, React, primitives, nativeApply) {
    const native = ctx.get('workspaces').list
    const sessions = ctx.get('sessions').list
    let seen, seenMoves, snapshot, browserActions
    const listeners = new Set()
    const emit = () => { for (const listener of [...listeners]) listener() }
    const projected = {
      getSnapshot: () => {
        const source = native.getSnapshot()
        if (source === seen && moves === seenMoves) return snapshot
        seen = source; seenMoves = moves
        const targets = new Set(source.items.map(item => item.workspaceId))
        const active = new Map([...moves].filter(([, target]) => target === '' || targets.has(target)))
        if (!active.size) return (snapshot = source)
        const byTarget = new Map()
        for (const [id, target] of active) {
          if (!byTarget.has(target)) byTarget.set(target, [])
          byTarget.get(target).push(id)
        }
        snapshot = { ...source, items: source.items.map(item => {
          const kept = item.sessionIds.filter(id => !active.has(id) || active.get(id) === item.workspaceId)
          const ids = new Set(kept)
          const added = (byTarget.get(item.workspaceId) || []).filter(id => !ids.has(id))
          if (!added.length && kept.length === item.sessionIds.length) return item
          return { ...item, sessionIds: [...kept, ...added] }
        }) }
        return snapshot
      },
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    }
    const stop = native.subscribe(emit)
    const openRowMenu = event => {
      const row = event.target instanceof Element ? event.target.closest('[data-row-key^="session:"]') : null
      const button = row?.querySelector('button[aria-haspopup="menu"]') || row?.querySelector('button')
      if (!button || !validSession(row.dataset.rowKey.slice(8))) return
      event.preventDefault()
      if (button.getAttribute('aria-expanded') !== 'true') button.click()
    }
    document.addEventListener('contextmenu', openRowMenu)
    const storageChanged = event => {
      if (event.key !== storageKey && event.key !== null) return
      moves = read(); emit()
    }
    window.addEventListener('storage', storageChanged)
    const usePresentation = selector => selector(React.useSyncExternalStore(projected.subscribe, projected.getSnapshot))
    let request = null
    const requestListeners = new Set()
    const changeRequest = next => { request = next; for (const listener of requestListeners) listener() }
    const useRequest = () => React.useSyncExternalStore(
      React.useCallback(listener => { requestListeners.add(listener); return () => requestListeners.delete(listener) }, []),
      () => request,
    )
    const labels = {
      zh: { move: '移动到工作区', hint: '只调整会话分组，任务目录保持不变。', ungrouped: '未分组',
        current: '当前', cancel: '取消', close: '关闭', empty: '未命名工作区',
        failed: '保存失败，请重试。原分组已保留。', gone: '这个会话或工作区已不存在，请重新选择。' },
      en: { move: 'Move to workspace', hint: 'Changes the conversation group. The task directory stays the same.',
        ungrouped: 'Ungrouped', current: 'Current', cancel: 'Cancel', close: 'Close', empty: 'Untitled workspace',
        failed: 'Could not save. The previous group was kept. Please try again.', gone: 'This conversation or workspace is no longer available.' },
    }
    ctx.effect(() => ctx.locale.register(namespace, labels), 'veil workspace move: locale')

    function move(sessionId, target) {
      const source = native.getSnapshot()
      if (!validSession(sessionId) || !sessions.getSnapshot().byId[sessionId]
        || !validTarget(target) || (target !== '' && !source.items.some(item => item.workspaceId === target))) throw new Error('gone')
      const current = projected.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))?.workspaceId ?? ''
      if (current === target) return
      // Save first. A quota/disk error must leave both the visible and saved group untouched.
      const next = new Map(moves)
      const original = source.items.find(item => item.sessionIds.includes(sessionId))?.workspaceId ?? ''
      if (target === original) next.delete(sessionId)
      else { next.delete(sessionId); next.set(sessionId, target) }
      if (next.size > 10000) throw new Error('failed')
      const serialized = JSON.stringify({ version: 1, moves: [...next] })
      if (serialized.length > 2 * 1024 * 1024) throw new Error('failed')
      localStorage.setItem(storageKey, serialized)
      moves = next
      browserActions?.setGroupExpanded(target, true)
      emit()
    }
    function MoveMenu({ sessionId, displayTitle, useMenuOpenState, t }) {
      const [, setOpen] = useMenuOpenState()
      return React.createElement(primitives.MenuItemButton, {
        icon: React.createElement(primitives.IconFolderCloseRegular),
        onSelect: () => { setOpen(false); changeRequest({ sessionId, displayTitle }) },
      }, t('move'))
    }
    function Picker({ t }) {
      const pending = useRequest()
      return pending ? React.createElement(PickerForm, { key: pending.sessionId, pending, t }) : null
    }
    function PickerForm({ pending, t }) {
      const state = React.useSyncExternalStore(projected.subscribe, projected.getSnapshot)
      const [error, setError] = React.useState('')
      const current = state.items.find(item => item.sessionIds.includes(pending.sessionId))?.workspaceId ?? ''
      const pick = target => {
        try { move(pending.sessionId, target); changeRequest(null) }
        catch (reason) { setError(t(reason.message === 'gone' ? 'gone' : 'failed')) }
      }
      const rows = [...state.items.map(item => ({ id: item.workspaceId, title: item.title || t('empty'), path: item.path })), { id: '', title: t('ungrouped') }]
      return React.createElement(primitives.Modal, {
        open: true, onClose: () => changeRequest(null), closeLabel: t('close'),
        title: t('move'), description: t('hint'),
        footer: React.createElement(primitives.Button, { variant: 'outline', onClick: () => changeRequest(null) }, t('cancel')),
      }, React.createElement('div', { className: 'veil-workspace-picker', 'aria-label': t('move') },
        rows.map(row => React.createElement('button', {
          key: row.id, type: 'button', className: 'veil-workspace-target', disabled: current === row.id,
          'aria-current': current === row.id ? 'true' : undefined, onClick: () => pick(row.id),
        }, React.createElement(primitives.IconFolderCloseRegular, { size: 18 }),
        React.createElement('span', { className: 'veil-workspace-target-text' },
          React.createElement('span', null, row.title), row.path ? React.createElement('small', { title: row.path }, row.path) : null),
        current === row.id ? React.createElement('small', null, t('current')) : null))),
      error ? React.createElement('p', { role: 'alert', className: 'veil-workspace-error' }, error) : null)
    }

    // Wrap the public sidebar component registration, leaving its native store,
    // keyed rows, opening callbacks, streams and all existing actions intact.
    const slots = ctx.slots
    const originalInject = slots.inject
    slots.inject = function (name, factory, ...args) {
      if (name !== 'sidebar.workspaces') return originalInject.call(this, name, factory, ...args)
      return originalInject.call(this, name, (...factoryArgs) => {
        const register = slots.register
        slots.register = function (definition, Component, ...rest) {
          if (definition.name !== 'sidebar.workspaces') return register.call(this, definition, Component, ...rest)
          function VeilWorkspaceBrowser(props) {
            browserActions = props.actions
            return React.createElement(Component, { ...props, useWorkspaces: usePresentation })
          }
          return register.call(this, definition, VeilWorkspaceBrowser, ...rest)
        }
        try { return factory(...factoryArgs) } finally { slots.register = register }
      }, ...args)
    }
    try { nativeApply(ctx) } finally { slots.inject = originalInject }
    slots.inject('sidebar.workspaces.session.menu.item', () => slots.register({
      name: 'sidebar.workspaces.session.menu.item', id: 'veil.move-workspace', order: 250, locale: namespace,
    }, MoveMenu))
    slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'veil.move-workspace', locale: namespace }, Picker))
    ctx.effect(() => () => {
      stop(); window.removeEventListener('storage', storageChanged)
      document.removeEventListener('contextmenu', openRowMenu)
      listeners.clear(); requestListeners.clear(); browserActions = null
    }, 'veil workspace move: cleanup')
    document.documentElement.dataset.veilWorkspaceMove = 'ready'
  }

  function wrap(registration) {
    if (registration?.id !== moduleId || wrappedFactories.has(registration.factory)) return registration
    const factory = registration.factory
    const wrapped = function (require) {
      const exports = factory(require)
      const React = require('react')
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
      return { ...exports, apply: ctx => {
        let started = false
        try {
          return extend(ctx, React, primitives, value => { started = true; return exports.apply(value) })
        } catch (error) {
          // A future native plugin contract change must not prevent Harness boot.
          // Errors from Harness itself still propagate normally.
          if (started) throw error
          console.warn('Veil workspace grouping is unavailable for this Harness version.')
          return exports.apply(ctx)
        }
      } }
    }
    wrappedFactories.add(wrapped)
    return { ...registration, factory: wrapped }
  }
  function attach(facade) {
    if (!facade || typeof facade.load !== 'function') return facade
    let load = facade.load
    // The native bootstrap replaces queue-mode load with the live loader once.
    // Keep wrapping registrations across that transition without polling.
    Object.defineProperty(facade, 'load', {
      configurable: true,
      get: () => function (registration) { return load.call(this, wrap(registration)) },
      set: next => { load = next },
    })
    if (Array.isArray(facade.pendingQueue)) {
      for (let index = 0; index < facade.pendingQueue.length; index++) facade.pendingQueue[index] = wrap(facade.pendingQueue[index])
    }
    return facade
  }
  let facade = attach(window.__ModuleLoader__)
  Object.defineProperty(window, '__ModuleLoader__', {
    configurable: true, get: () => facade, set: value => { facade = attach(value) },
  })
}

if (process.type === 'renderer') {
  require('electron').contextBridge.executeInMainWorld({ func: installWorkspacePresentation })
} else {
  module.exports = { installWorkspacePresentation }
}
