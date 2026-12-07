import { afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import ConversationPermissions from '../../components/ConversationPermissions.vue'
import QuietSelect from '../../components/QuietSelect.vue'
afterEach(() => { delete window.veilDesktop })
it('uses one collapsed custom-permission entry and dismisses the member panel with Escape', async () => {
  const wrapper=mount(ConversationPermissions,{props:{group:{id:'g',agentKinds:['codex','claude'],allowWrite:true,agentPermissionModes:{codex:'full-access',claude:'read-only'}}}})
  expect(wrapper.get('summary').text()).toMatch(/自定义|Custom/)
  expect(wrapper.get('details').attributes('open')).toBeUndefined()
  wrapper.get('details').element.open=true
  await wrapper.get('details').trigger('keydown',{key:'Escape'})
  expect(wrapper.get('details').element.open).toBe(false)
  expect(wrapper.text()).not.toMatch(/设置将用于下次调用/)
  wrapper.unmount()
})
const group = { id: 'g1', conversationType: 'direct', directAgentKind: 'codex', allowWrite: false }
it('shows current permissions and sends an explicit write/full-access choice', async () => {
  const updateGroup = vi.fn().mockResolvedValue({})
  window.veilDesktop = { localWorkspace: { updateGroup } }
  const wrapper = mount(ConversationPermissions, { props: { group } })
  expect(wrapper.getComponent(QuietSelect).props('modelValue')).toBe('read-only')
  wrapper.getComponent(QuietSelect).vm.$emit('update:modelValue', 'full-access')
  await flushPromises()
  expect(updateGroup).toHaveBeenCalledWith('g1', { allowWrite: true, codexFullAccess: true })
  await wrapper.setProps({ group: { ...group, allowWrite: true, codexFullAccess: true } })
  expect(wrapper.getComponent(QuietSelect).props('modelValue')).toBe('full-access')
  wrapper.unmount()
})
it('offers no full access to groups or other agents and disables changes during execution', () => {
  const wrapper = mount(ConversationPermissions, { props: { group: { ...group, directAgentKind: 'hermes' }, running: true } })
  expect(wrapper.getComponent(QuietSelect).props('options').map(o => o.value)).toEqual(['read-only', 'workspace-write'])
  expect(wrapper.getComponent(QuietSelect).props('disabled')).toBe(true)
  wrapper.unmount()
})

it('linked Harness chats offer read-only and workspace writes without an ambiguous native-permissions mode', () => {
  const wrapper=mount(ConversationPermissions,{props:{group:{...group,directAgentKind:'deepseek-harness',harnessSessionId:'session-linked'}}})
  const options=wrapper.getComponent(QuietSelect).props('options')
  expect(options.map(o=>o.value)).toEqual(['read-only','workspace-write','full-access'])
  expect(options[1].description).toMatch(/Harness/)
  expect(wrapper.getComponent(QuietSelect).props('modelValue')).toBe('read-only')
  wrapper.unmount()
})
it('group full access targets only supported members and permits an individual read-only override', async () => {
  const updateGroup = vi.fn().mockResolvedValue({})
  window.veilDesktop = { localWorkspace: { updateGroup } }
  const mixed = { id:'g2', conversationType:'group', agentKinds:['codex','claude','deepseek-harness'], allowWrite:true }
  const wrapper = mount(ConversationPermissions, { props:{ group:mixed } })
  wrapper.findAllComponents(QuietSelect)[0].vm.$emit('update:modelValue','full-access')
  await flushPromises()
  expect(updateGroup).toHaveBeenLastCalledWith('g2', {allowWrite:true,codexFullAccess:false,agentPermissionModes:{codex:'full-access',claude:'full-access','deepseek-harness':'workspace-write'}})
  expect(wrapper.findAllComponents(QuietSelect)[3].props('options').map(o=>o.value)).not.toContain('full-access')
  wrapper.findAllComponents(QuietSelect)[2].vm.$emit('update:modelValue','read-only')
  await flushPromises()
  expect(updateGroup).toHaveBeenLastCalledWith('g2', {agentPermissionModes:{claude:'read-only'}})
  wrapper.unmount()
})
