import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import SharedSshSettings from '../../components/SharedSshSettings.vue'
import { setLocale } from '../../i18n.js'

const Workbench = defineComponent({
  props: ['serverId', 'serverLabel', 'autoConnect'], emits: ['select-server'],
  template: '<section class="workbench-stub"><slot name="server" :locked="false" /><slot name="tools" /><slot name="panel" /></section>',
})
const row = { id: 'server1', label: 'Build host', host: '192.0.2.20', username: 'ubuntu', port: 22, keyName: 'id_ed25519', enabled: true,
  lastCheck: { ok: true, checkedAt: '2026-11-23T14:27:24.743Z' } }
let api, wrapper
beforeEach(() => {
  setLocale('en')
  api = { list: vi.fn().mockResolvedValue([row]), save: vi.fn().mockResolvedValue([row]), query: vi.fn().mockResolvedValue({ ok: true, output: 'active', durationMs: 10 }) }
  window.veilDesktop = { sharedSsh: api }
})
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop })
async function render() { wrapper = mount(SharedSshSettings, { global: { stubs: { SshTerminalWindow: Workbench } } }); await flushPromises(); return wrapper }

it('prioritizes the terminal and keeps server metadata and query tools collapsed', async () => {
  await render()
  expect(wrapper.getComponent(Workbench).props()).toMatchObject({ serverId: 'server1', autoConnect: false })
  expect(wrapper.find('.ssh-management').exists()).toBe(false)
  expect(wrapper.find('form').exists()).toBe(false)
  expect(wrapper.find('h2').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('Chats receive server instructions')
  expect(wrapper.get('.ssh-server-picker').element.open).toBe(false)
  expect(api.query).not.toHaveBeenCalled()
  await wrapper.get('.ssh-manage-toggle').trigger('click')
  expect(wrapper.get('.ssh-management').text()).toContain('Agent queries are read-only')
  expect(wrapper.get('.ssh-check-time').text()).not.toContain('T14:27:24.743Z')
  await wrapper.get('.ssh-query-actions button').trigger('click'); await flushPromises()
  expect(api.query).toHaveBeenCalledWith('server1', 'identity')
  expect(wrapper.get('pre').text()).toBe('active')
  await wrapper.get('.ssh-management-header button').trigger('click')
  await wrapper.get('form').trigger('submit'); await flushPromises()
  const { lastCheck, ...expected } = row
  expect(api.save).toHaveBeenCalledWith(expected)
})

it('switches saved servers without remounting the terminal and synchronizes tab selection', async () => {
  const second = { ...row, id: 'server2', label: 'Second host' }
  api.list.mockResolvedValue([row, second])
  await render()
  const workbench = wrapper.getComponent(Workbench).vm
  await wrapper.get('.ssh-server-picker summary').trigger('click')
  await wrapper.findAll('.ssh-server-menu button')[1].trigger('click'); await flushPromises()
  expect(wrapper.getComponent(Workbench).vm).toBe(workbench)
  expect(wrapper.getComponent(Workbench).props('serverId')).toBe('server2')
  expect(wrapper.get('.ssh-server-picker').element.open).toBe(false)
  wrapper.getComponent(Workbench).vm.$emit('select-server', 'server1'); await flushPromises()
  expect(wrapper.getComponent(Workbench).props('serverId')).toBe('server1')
})

it('dismisses the picker with outside press and Escape, then closes management', async () => {
  await render()
  wrapper.get('.ssh-server-picker').element.open = true
  document.dispatchEvent(new Event('pointerdown'))
  expect(wrapper.get('.ssh-server-picker').element.open).toBe(false)
  await wrapper.get('.ssh-manage-toggle').trigger('click')
  wrapper.get('.ssh-server-picker').element.open = true
  await wrapper.trigger('keydown', { key: 'Escape' })
  expect(wrapper.get('.ssh-server-picker').element.open).toBe(false)
  expect(wrapper.find('.ssh-management').exists()).toBe(true)
  await wrapper.trigger('keydown', { key: 'Escape' })
  expect(wrapper.find('.ssh-management').exists()).toBe(false)
})

it('provides an inline add-server form when no servers are saved', async () => {
  api.list.mockResolvedValue([])
  await render()
  expect(wrapper.findComponent(Workbench).exists()).toBe(false)
  await wrapper.get('.ssh-add-first').trigger('click')
  const inputs = wrapper.findAll('form input:not([type="checkbox"])')
  for (const [index, value] of ['Build host', '192.0.2.20', 'ubuntu', '22', 'id_ed25519'].entries()) await inputs[index].setValue(value)
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(api.save).toHaveBeenCalledWith({ label: 'Build host', host: '192.0.2.20', username: 'ubuntu', port: 22, keyName: 'id_ed25519', enabled: true })
  expect(wrapper.getComponent(Workbench).props('serverId')).toBe('server1')
})
