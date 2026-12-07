import { nextTick, onBeforeUnmount, onMounted, reactive, watch } from 'vue'
import { translateError } from '../i18n.js'

export function useConversationFolders({ selectedGroupId }) {
  const workspace = window.veilDesktop?.localWorkspace
  const api = workspace?.conversationFolders
  const manager = reactive({ enabled: Boolean(api), state: { folders: [], assignments: {} }, dialog: null,
    pending: false, error: '', loadError: '', name: '', destination: '', trigger: null })
  let unsubscribe, epoch = 0, disposed = false, loaded = false, pendingReveal = ''
  function revealSelection() {
    if (!pendingReveal || !loaded || manager.pending || disposed) return
    const id = pendingReveal
    pendingReveal = ''
    const folder = manager.state.folders.find(f => f.id === manager.state.assignments[id])
    if (folder?.collapsed) void mutate('save', { id: folder.id, collapsed: false })
  }
  async function load() {
    if (!api) return
    const token = ++epoch
    try {
      const state = await api.get()
      if (!disposed && token === epoch) { manager.state = state; manager.loadError = ''; loaded = true; revealSelection() }
    } catch (error) { if (!disposed && token === epoch) manager.loadError = translateError(error) }
  }
  manager.foldersFor = kind => manager.state.folders.filter(folder => folder.agentKind === kind)
  manager.sections = (kind, groups, visible) => {
    const folders = manager.foldersFor(kind)
    if (!folders.length) return [{ id: 'unclassified', folder: null, groups: visible, showLabel: false }]
    const assignments = manager.state.assignments
    return [...folders.map(folder => ({ id: folder.id, folder, groups: groups.filter(g => assignments[g.id] === folder.id), showLabel: true })),
      { id: 'unclassified', folder: null, groups: groups.filter(g => !assignments[g.id]), showLabel: true }]
  }
  manager.open = (mode, data, trigger) => {
    manager.dialog = { mode, ...data }; manager.name = data.folder?.name || ''
    manager.destination = manager.state.assignments[data.groupId] || ''
    manager.error = ''; manager.trigger = trigger || document.activeElement
  }
  manager.close = () => {
    manager.dialog = null
    const trigger = manager.trigger
    nextTick(() => { if (trigger?.isConnected) trigger.focus() })
  }
  async function mutate(method, input) {
    if (manager.pending || !api) return false
    manager.pending = true; manager.error = ''; ++epoch
    try {
      const state = await api[method](input)
      if (!disposed) { ++epoch; manager.state = state; manager.loadError = ''; loaded = true }
      return true
    } catch (error) { if (!disposed) manager.error = translateError(error); return false }
    finally { manager.pending = false; revealSelection() }
  }
  manager.submit = async () => {
    const dialog = manager.dialog
    if (!dialog) return
    const { mode, folder, agentKind, groupId } = dialog
    const ok = mode === 'move' ? await mutate('move', { groupId, folderId: manager.destination || null })
      : mode === 'remove' ? await mutate('remove', folder.id)
        : await mutate('save', { ...(folder ? { id: folder.id } : { agentKind }), name: manager.name.trim() })
    if (ok && manager.dialog === dialog) manager.close()
  }
  manager.toggle = folder => mutate('save', { id: folder.id, collapsed: !folder.collapsed })
  watch(() => selectedGroupId?.value, id => {
    pendingReveal = id || ''
    revealSelection()
  }, { immediate: true })
  onMounted(() => { if (api) { void load(); unsubscribe = workspace?.onChanged?.(() => { void load() }) } })
  onBeforeUnmount(() => { disposed = true; ++epoch; unsubscribe?.() })
  return manager
}
