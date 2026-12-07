import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CodexQuota from '../../components/CodexQuota.vue'
import { locale } from '../../i18n.js'
import { chooseSelect } from './select-test-helpers.js'

const value = { mode: 'auto', activeSource: 'account', plan: 'plus', status: 'ready', error: '', updatedAt: Date.now(), relayAvailable: true,
  buckets: [{ id: 'codex', windows: [{ remaining: 100, minutes: 300, resetsAt: Date.now() + 3600000 }, { remaining: 2, minutes: 10080, resetsAt: null }] }] }
let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop; vi.useRealTimers() })
function setup(initial = value) {
  locale.value = 'en'
  let listener
  const unsubscribe = vi.fn()
  const bridge = { get: vi.fn(async () => initial), refresh: vi.fn(async () => initial), setMode: vi.fn(async mode => ({ ...initial, mode })), onChanged: vi.fn(fn => { listener = fn; return unsubscribe }) }
  window.veilDesktop = { codexAccount: bridge }
  wrapper = mount(CodexQuota)
  return { bridge, update: state => listener(state), unsubscribe }
}
describe('Codex quota', () => {
  it('preserves a proxy draft during refresh and saves only the explicit local address', async () => {
    const { bridge, update } = setup()
    bridge.setProxy = vi.fn(async proxyUrl => ({ ...value, proxyUrl }))
    await flushPromises()
    await wrapper.get('.quota-summary').trigger('click'); await flushPromises()
    await wrapper.get('.quota-proxy input').setValue('http://127.0.0.1:7890')
    update({ ...value, proxyUrl: '' }); await flushPromises()
    expect(wrapper.get('.quota-proxy input').element.value).toBe('http://127.0.0.1:7890')
    bridge.refresh.mockImplementation(async () => ({ ...value, proxyUrl: 'http://127.0.0.1:7890' }))
    await wrapper.get('.quota-proxy').trigger('submit'); await flushPromises()
    expect(bridge.setProxy).toHaveBeenCalledWith('http://127.0.0.1:7890')
    update({ ...value, running: true }); await flushPromises()
    expect(wrapper.get('.quota-proxy input').element.disabled).toBe(true)
  })
  it('shows real remaining values and unknown reset; details close with Escape', async () => {
    setup(); await flushPromises()
    expect(wrapper.text()).toContain('5 hours 100% · Weekly 2%')
    expect(wrapper.find('.quota-details').exists()).toBe(false)
    await wrapper.get('.quota-summary').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('Plus')
    expect(wrapper.text()).toContain('Reset time unknown')
    expect(wrapper.findAll('.quota-large-ring .quota-value')).toHaveLength(2)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flushPromises()
    expect(wrapper.find('.quota-details').exists()).toBe(false)
  })
  it('preserves previous values when stale and treats missing data as unavailable', async () => {
    const { update } = setup(); await flushPromises()
    await wrapper.get('.quota-summary').trigger('click'); await flushPromises()
    update({ ...value, status: 'stale', error: 'timeout' }); await flushPromises()
    expect(wrapper.text()).toContain('Last record')
    expect(wrapper.text()).toContain('Weekly 2%')
    update({ ...value, buckets: [], status: 'error' }); await flushPromises()
    expect(wrapper.text()).toContain('Usage unavailable')
    expect(wrapper.text()).not.toContain('0%')
    expect(wrapper.find('.quota-large-ring').exists()).toBe(false)
    expect(wrapper.find('.quota-empty').exists()).toBe(true)
  })
  it('saves only the mode and shows an independently billed relay', async () => {
    const { bridge, update } = setup(); await flushPromises()
    await wrapper.get('.quota-summary').trigger('click'); await flushPromises()
    await chooseSelect(wrapper.get('.quota-mode .quiet-select'), 'relay')
    expect(bridge.setMode).toHaveBeenCalledWith('relay')
    update({ ...value, activeSource: 'relay', mode: 'relay' }); await flushPromises()
    expect(wrapper.text()).toContain('Relay is billed separately')
  })
  it('unsubscribes and stops polling after unmount', async () => {
    vi.useFakeTimers()
    const { bridge, unsubscribe } = setup(); await flushPromises()
    const calls = bridge.refresh.mock.calls.length
    wrapper.unmount(); wrapper = null
    await vi.advanceTimersByTimeAsync(360000)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(bridge.refresh).toHaveBeenCalledTimes(calls)
  })
  it('shows a single returned period without inventing another one', async () => {
    setup({ ...value, buckets: [{ id: 'codex', windows: [value.buckets[0].windows[1]] }] }); await flushPromises()
    expect(wrapper.text()).toContain('Weekly 2%')
    expect(wrapper.text()).not.toContain('5 hours')
  })
})
