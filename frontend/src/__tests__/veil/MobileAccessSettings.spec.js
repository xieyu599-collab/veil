import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MobileAccessSettings from '../../components/MobileAccessSettings.vue'
import { locale } from '../../i18n.js'
let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop; vi.useRealTimers(); vi.restoreAllMocks() })

async function setup(initial = {}, language = 'zh') {
  vi.useFakeTimers(); locale.value = language
  let snapshot = { enabled: false, accessMode: 'all', devices: [], groupIds: [], pairingExpiresAt: 0,
    groups: [{ id: 'direct', name: 'Private conversation name', allowWrite: true }], ...initial }
  const api = { status: vi.fn(async () => ({ ...snapshot })),
    configure: vi.fn(async input => (snapshot = { ...snapshot, ...input, pairingExpiresAt: 0 })),
    beginPairing: vi.fn(async () => { snapshot.pairingExpiresAt = Date.now() + 120000; return { code: '12345678', expiresAt: snapshot.pairingExpiresAt } }),
    revoke: vi.fn(async id => (snapshot = { ...snapshot, devices: snapshot.devices.filter(device => device.id !== id) })) }
  window.veilDesktop = { mobileAccess: api }
  wrapper = mount(MobileAccessSettings); await flushPromises()
  return { api, update: patch => { snapshot = { ...snapshot, ...patch } } }
}

it('pairs all current and future conversations without listing names or requiring a selection', async () => {
  const { api } = await setup()
  expect(wrapper.text()).toContain('全部会话')
  expect(wrapper.text()).toContain('新建的单聊与协作群')
  expect(wrapper.text()).not.toContain('Private conversation name')
  expect(wrapper.find('fieldset,input[type="checkbox"]').exists()).toBe(false)
  expect(wrapper.get('details').attributes('open')).toBeUndefined()
  expect(api.configure).not.toHaveBeenCalled()
  await wrapper.get('.mobile-pair-button').trigger('click'); await flushPromises()
  expect(api.configure).toHaveBeenCalledExactlyOnceWith({ enabled: true, accessMode: 'all', groupIds: [] })
  expect(api.beginPairing).toHaveBeenCalledTimes(1)
  expect(wrapper.get('.mobile-pair-code strong').attributes('aria-label')).toBe('12345678')
  await vi.advanceTimersByTimeAsync(121000)
  expect(wrapper.find('.mobile-pair-code').exists()).toBe(false)
})

it('polls paired devices, clears a consumed code, and supports revocation and disabling', async () => {
  const { api, update } = await setup({ enabled: true })
  await wrapper.get('.mobile-pair-button').trigger('click'); await flushPromises()
  expect(api.configure).not.toHaveBeenCalled()
  update({ devices: [{ id: 'phone', name: 'My phone', accessMode: 'all', online: true, lastSeenAt: Date.now() }], pairingExpiresAt: 0 })
  await vi.advanceTimersByTimeAsync(5000); await flushPromises()
  expect(wrapper.find('.mobile-pair-code').exists()).toBe(false)
  expect(wrapper.text()).toContain('My phone')
  expect(wrapper.text()).toContain('当前在线')
  update({ devices: [{ id: 'phone', name: 'My phone', accessMode: 'all', online: false, lastSeenAt: Date.now() - 120000 }] })
  await vi.advanceTimersByTimeAsync(5000); await flushPromises()
  expect(wrapper.text()).toContain('当前离线')
  expect(wrapper.text()).toContain('2 分钟前')
  await wrapper.get('.mobile-device-revoke').trigger('click'); await flushPromises()
  expect(api.revoke).toHaveBeenCalledWith('phone')
  expect(wrapper.text()).not.toContain('My phone')
  await wrapper.get('[role="switch"]').trigger('click'); await flushPromises()
  expect(api.configure).toHaveBeenLastCalledWith({ enabled: false, accessMode: 'all', groupIds: [] })
  expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('false')
})

it('does not expand legacy permissions on mount or disable; pairing explicitly opts into all', async () => {
  const initial = { enabled: true, accessMode: 'selected', groupIds: ['direct'], devices: [{ id: 'old', name: 'Old phone' }] }
  const { api } = await setup(initial)
  expect(api.configure).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('保留原访问范围')
  await wrapper.get('[role="switch"]').trigger('click'); await flushPromises()
  expect(api.configure).toHaveBeenLastCalledWith({ enabled: false, accessMode: 'selected', groupIds: ['direct'] })
  await wrapper.get('.mobile-pair-button').trigger('click'); await flushPromises()
  expect(api.configure).toHaveBeenLastCalledWith({ enabled: true, accessMode: 'all', groupIds: [] })
  expect(wrapper.text()).toContain('保留原访问范围')
})

it('reports failure, prevents duplicate pairing, and never exposes a failed code', async () => {
  const { api } = await setup({}, 'en')
  let reject
  api.beginPairing.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail }))
  const pair = wrapper.get('.mobile-pair-button')
  await pair.trigger('click'); await flushPromises()
  await pair.trigger('click'); await flushPromises()
  expect(api.beginPairing).toHaveBeenCalledTimes(1)
  expect(pair.attributes('disabled')).toBeDefined()
  reject(new Error('unavailable')); await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('Operation failed')
  expect(wrapper.find('.mobile-pair-code').exists()).toBe(false)
})

it('prevents an older background status response from replacing a newer pairing result', async () => {
  const { api } = await setup({ enabled: true })
  let resolve
  api.status.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await vi.advanceTimersByTimeAsync(5000)
  await wrapper.get('.mobile-pair-button').trigger('click'); await flushPromises()
  expect(wrapper.find('.mobile-pair-code').exists()).toBe(true)
  resolve({ enabled: true, accessMode: 'all', devices: [], groupIds: [], pairingExpiresAt: 0 })
  await flushPromises()
  expect(wrapper.find('.mobile-pair-code').exists()).toBe(true)
})

it('keeps connection details collapsed, localizes copy and permits Escape dismissal', async () => {
  const { api } = await setup({ enabled: true, port: 18789 }, 'en')
  expect(wrapper.text()).toContain('Phone connection')
  expect(wrapper.text()).toContain('All conversations')
  const details = wrapper.get('details')
  expect(details.attributes('open')).toBeUndefined()
  details.element.open = true
  await details.get('summary').trigger('keydown', { key: 'Escape' })
  expect(details.element.open).toBe(false)
  wrapper.unmount(); wrapper = null
  const calls = api.status.mock.calls.length
  // Flush the browser's queued details toggle event as well as timer deadlines.
  await vi.advanceTimersByTimeAsync(15000)
  expect(api.status).toHaveBeenCalledTimes(calls)
  expect(vi.getTimerCount()).toBe(0)
})

it('reports initial status failure without permitting an uninitialized operation', async () => {
  locale.value = 'en'
  window.veilDesktop = { mobileAccess: { status: vi.fn().mockRejectedValue(new Error('unavailable')) } }
  wrapper = mount(MobileAccessSettings); await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('Operation failed')
  expect(wrapper.get('.mobile-pair-button').attributes('disabled')).toBeDefined()
})
