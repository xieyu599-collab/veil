import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLocale } from '../../i18n.js'
import { mountApp } from './app-test-harness.js'
let fixture, data
beforeEach(() => { localStorage.clear(); localStorage.setItem('veil-onboarding-seen-v1', '1'); setLocale('en')
  data = { version: 1, folders: [], assignments: {} } })
afterEach(() => { fixture?.wrapper.unmount(); delete window.veilDesktop; document.body.innerHTML = ''; vi.restoreAllMocks() })
const dialog = () => new DOMWrapper(document.querySelector('.conversation-folder-dialog'))
async function submit() { await dialog().trigger('submit'); await flushPromises() }
async function setup() {
  fixture = await mountApp(({ state, bridge }) => {
    for (const id of ['a', 'b']) state.groups.push({ id, name: `Chat ${id}`, conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: 'E:/original', allowWrite: false })
    const snapshot = () => structuredClone(data)
    bridge.localWorkspace.conversationFolders = {
      get: vi.fn(async () => snapshot()),
      save: vi.fn(async input => {
        let folder = data.folders.find(f => f.id === input.id)
        if (!folder) { folder = { id: 'folder-1', collapsed: false, ...input }; data.folders.push(folder) }
        else Object.assign(folder, input)
        return snapshot()
      }),
      move: vi.fn(async ({ groupId, folderId }) => { if (folderId) data.assignments[groupId] = folderId; else delete data.assignments[groupId]; return snapshot() }),
      remove: vi.fn(async id => { data.folders = data.folders.filter(f => f.id !== id); data.assignments = {}; return snapshot() }),
    }
  })
  return fixture.wrapper
}
it('creates folders, moves through the existing context menu, renames and preserves chats on folder deletion', async () => {
  const wrapper = await setup(), before = JSON.stringify(fixture.state)
  await wrapper.get('.folder-create').trigger('click'); await flushPromises()
  expect(document.body.style.overflow).toBe('hidden')
  await dialog().get('input').setValue('Projects'); await submit()
  expect(wrapper.get('.conversation-folder-toggle').text()).toContain('Projects')
  await wrapper.findAll('.direct-session-open').find(b => b.text() === 'Chat a').trigger('contextmenu')
  await flushPromises()
  const move = [...document.querySelectorAll('.agent-consultation-menu button')].find(b => b.textContent.includes('Move to folder'))
  move.click(); await flushPromises()
  await dialog().get('select').setValue('folder-1'); await submit()
  expect(wrapper.findAll('.folder-child')).toHaveLength(1)
  await wrapper.get('.folder-rename').trigger('click'); await flushPromises()
  await dialog().get('input').setValue('Learning'); await submit()
  expect(wrapper.get('.conversation-folder-toggle').text()).toContain('Learning')
  await wrapper.get('.conversation-folder-toggle').trigger('click'); await flushPromises()
  expect(wrapper.findAll('.folder-child')).toHaveLength(0)
  expect(wrapper.get('.conversation-folder-toggle').attributes('aria-expanded')).toBe('false')
  await wrapper.get('.folder-remove').trigger('click'); await flushPromises()
  expect(dialog().text()).toContain('Chat history, working directories and shared memory settings are preserved')
  await submit()
  expect(wrapper.findAll('.direct-session-open')).toHaveLength(2)
  expect(JSON.stringify(fixture.state)).toBe(before)
  expect(fixture.bridge.localWorkspace.deleteGroup).not.toHaveBeenCalled()
})
it('loads saved classifications and dismisses rename with Escape, restoring focus and scroll', async () => {
  data = { version: 1, folders: [{ id: 'folder-1', name: 'Saved', agentKind: 'codex', collapsed: true }], assignments: { a: 'folder-1' } }
  const wrapper = await setup()
  expect(wrapper.findAll('.direct-session-open').map(b => b.text())).toEqual(['Chat b'])
  await wrapper.get('.folder-rename').trigger('click'); await flushPromises()
  expect(dialog().get('input').element.value).toBe('Saved')
  await dialog().trigger('keydown', { key: 'Escape' }); await flushPromises()
  expect(document.querySelector('.conversation-folder-dialog')).toBeNull()
  expect(document.activeElement).toBe(wrapper.get('.folder-rename').element)
  expect(document.body.style.overflow).not.toBe('hidden')
  expect(data.folders[0].name).toBe('Saved')
})
it('can expand and collapse an empty folder without creating an Agent conversation', async () => {
  data.folders = [{ id: 'folder-1', name: 'Empty', agentKind: 'hermes', collapsed: false }]
  const wrapper = await setup()
  const agent = wrapper.findAll('.sidebar-agent-main').find(b => b.text().includes('Hermes'))
  expect(wrapper.findAll('.conversation-folder-toggle').some(b => b.text().includes('Empty'))).toBe(true)
  await agent.trigger('click'); await flushPromises()
  expect(wrapper.findAll('.conversation-folder-toggle').some(b => b.text().includes('Empty'))).toBe(false)
  expect(fixture.bridge.localWorkspace.createGroup).not.toHaveBeenCalled()
})
