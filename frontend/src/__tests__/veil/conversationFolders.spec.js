import { defineComponent, nextTick, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { useConversationFolders } from '../../composables/useConversationFolders.js'
let wrapper
afterEach(() => { wrapper?.unmount(); delete window.veilDesktop })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function setup({ selected = 'a', delayed = false, delayedSave = false } = {}) {
  const selection = ref(selected), initial = deferred(), write = deferred()
  let state = { folders: [{ id: 'folder-a', name: 'A', agentKind: 'codex', collapsed: true },
    { id: 'folder-b', name: 'B', agentKind: 'codex', collapsed: false }], assignments: { a: 'folder-a', b: 'folder-b' } }
  let listener, manager
  const api = { get: vi.fn(() => delayed ? initial.promise : Promise.resolve(structuredClone(state))),
    save: vi.fn(async input => {
      if (delayedSave) { delayedSave = false; await write.promise }
      Object.assign(state.folders.find(f => f.id === input.id), input)
      return structuredClone(state)
    }) }
  window.veilDesktop = { localWorkspace: { conversationFolders: api, onChanged: callback => { listener = callback; return () => {} } } }
  wrapper = mount(defineComponent({ setup() { manager = useConversationFolders({ selectedGroupId: selection }); return () => null } }))
  return { selection, initial, write, manager, api, resolveLoad: () => { delayed = false; initial.resolve(structuredClone(state)) },
    reload: () => listener() }
}
it('reveals a conversation selected before classifications arrive, then respects manual collapse and refresh', async () => {
  const f = setup({ delayed: true })
  expect(f.api.save).not.toHaveBeenCalled()
  f.resolveLoad(); await flushPromises()
  expect(f.manager.state.folders[0].collapsed).toBe(false)
  expect(f.api.save).toHaveBeenCalledOnce()
  await f.manager.toggle(f.manager.state.folders[0]); await flushPromises()
  expect(f.manager.state.folders[0].collapsed).toBe(true)
  f.reload(); await flushPromises()
  expect(f.manager.state.folders[0].collapsed).toBe(true)
  expect(f.api.save).toHaveBeenCalledTimes(2)
})
it('queues selected-conversation reveal behind an in-flight folder write', async () => {
  const f = setup({ selected: '', delayedSave: true }); await flushPromises()
  const writing = f.manager.toggle(f.manager.state.folders[1])
  f.selection.value = 'a'; await nextTick()
  expect(f.api.save).toHaveBeenCalledOnce()
  f.write.resolve(); await writing; await flushPromises()
  expect(f.api.save).toHaveBeenCalledTimes(2)
  expect(f.manager.state.folders[0].collapsed).toBe(false)
})
it('only reveals the latest selected conversation while loading and does not expand after navigating home', async () => {
  const f = setup({ delayed: true })
  f.selection.value = ''; await nextTick()
  f.resolveLoad(); await flushPromises()
  expect(f.api.save).not.toHaveBeenCalled()
  expect(f.manager.state.folders[0].collapsed).toBe(true)
  f.selection.value = 'a'; await flushPromises()
  expect(f.manager.state.folders[0].collapsed).toBe(false)
})
it('keeps an already expanded or unclassified selection without writing metadata', async () => {
  const f = setup({ selected: 'b' }); await flushPromises()
  expect(f.api.save).not.toHaveBeenCalled()
  f.selection.value = 'unclassified'; await flushPromises()
  expect(f.api.save).not.toHaveBeenCalled()
})
