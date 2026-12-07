import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DeepSeekQuota from '../../components/DeepSeekQuota.vue'
import DeepSeekAccountSettings from '../../components/DeepSeekAccountSettings.vue'
import { locale } from '../../i18n.js'

let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop; vi.useRealTimers() })

describe('DeepSeek account balance', () => {
  it('shows documented balance breakdown and opens the official usage page', async () => {
    const snapshot = { configured: true, status: 'ready', error: '', updatedAt: Date.now(), isAvailable: true,
      balances: [{ currency: 'CNY', total: 16.21, granted: 1, toppedUp: 15.21 }] }
    const bridge = { get: vi.fn(async () => snapshot), refresh: vi.fn(async () => snapshot), openUsage: vi.fn() }
    window.veilDesktop = { deepSeekAccount: bridge }
    locale.value = 'en'
    wrapper = mount(DeepSeekQuota)
    await flushPromises()
    expect(wrapper.text()).toContain('CN¥16.21')
    expect(wrapper.text()).not.toContain('Tokens')
    await wrapper.get('.deepseek-summary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Topped up CN¥15.21')
    expect(wrapper.text()).toContain('Granted CN¥1.00')
    await wrapper.get('.deepseek-open').trigger('click')
    expect(bridge.openUsage).toHaveBeenCalledOnce()
  })

  it('does not invent a zero balance when the response has no balance fields', async () => {
    const unavailable = { configured: true, status: 'error', balances: [], error: 'unavailable' }
    const bridge = { get: vi.fn(async () => unavailable), refresh: vi.fn(async () => unavailable) }
    window.veilDesktop = { deepSeekAccount: bridge }
    locale.value = 'en'
    wrapper = mount(DeepSeekQuota)
    await flushPromises()
    await wrapper.get('.deepseek-summary').trigger('click')
    expect(wrapper.text()).toContain('Balance unavailable')
    expect(wrapper.text()).not.toContain('CN¥0.00')
  })

  it('sends the key to secure storage and clears the input after saving', async () => {
    const bridge = { get: vi.fn(async () => ({ configured: false })), saveKey: vi.fn(async () => ({ configured: true })) }
    window.veilDesktop = { deepSeekAccount: bridge }
    locale.value = 'en'
    wrapper = mount(DeepSeekAccountSettings)
    await flushPromises()
    await wrapper.get('input').setValue('synthetic-deepseek-key')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(bridge.saveKey).toHaveBeenCalledWith('synthetic-deepseek-key')
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).toContain('Connected')
  })
})
