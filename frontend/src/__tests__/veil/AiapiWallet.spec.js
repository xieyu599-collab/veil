import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AiapiWallet from '../../components/AiapiWallet.vue'
import AiapiWalletSettings from '../../components/AiapiWalletSettings.vue'
import { locale } from '../../i18n.js'

let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop; vi.useRealTimers() })

describe('AI Market wallet', () => {
  it('shows a localized load failure and allows retry without restarting the app', async () => {
    const snapshot = { configured: false, accountStatus: 'disconnected' }
    const bridge = { get: vi.fn(async () => snapshot), connectAccount: vi.fn()
      .mockRejectedValueOnce(new Error('LOCAL_AIAPI_ACCOUNT_LOAD_FAILED')).mockResolvedValue(true) }
    window.veilDesktop = { aiapiWallet: bridge }
    locale.value = 'en'
    wrapper = mount(AiapiWallet)
    await flushPromises()
    await wrapper.get('.aiapi-wallet-summary').trigger('click')
    await wrapper.get('.aiapi-connect-account').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Check your connection')
    expect(wrapper.get('.aiapi-connect-account').attributes('disabled')).toBeUndefined()
    await wrapper.get('.aiapi-connect-account').trigger('click')
    await flushPromises()
    expect(bridge.connectAccount).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('automatically restores account balance without requiring an API Key', async () => {
    const bridge = { get: vi.fn(async () => ({ configured: false, accountStatus: 'pending' })),
      refresh: vi.fn(async () => ({ configured: false, accountStatus: 'ready', account: { balance: 132.46, used: 0, requests: 0, currency: 'USD' } })) }
    window.veilDesktop = { aiapiWallet: bridge }
    locale.value = 'en'
    wrapper = mount(AiapiWallet)
    await flushPromises()
    expect(bridge.refresh).toHaveBeenCalledOnce()
    expect(wrapper.get('.aiapi-wallet-summary').text()).toContain('$132.46')
  })

  it('keeps account balance separate from API Key usage and converts confirmed currency', async () => {
    const bridge = { get: vi.fn(async () => ({ configured: true, status: 'ready', usage: { used: 12, remaining: 88 }, updatedAt: Date.now() })),
      refresh: vi.fn(async () => ({ configured: true, status: 'ready', usage: { used: 12, remaining: 88 }, updatedAt: Date.now() })), open: vi.fn() }
    window.veilDesktop = { aiapiWallet: bridge }
    locale.value = 'en'
    wrapper = mount(AiapiWallet)
    await flushPromises()
    expect(wrapper.get('.aiapi-wallet-summary').text()).toContain('Connect account balance')
    expect(wrapper.get('.aiapi-wallet-summary').text()).not.toContain('12')
    await wrapper.get('.aiapi-wallet-summary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Raw key quota used: 12')
    expect(wrapper.find('.aiapi-account-values').exists()).toBe(false)
    await wrapper.get('.aiapi-open-wallet').trigger('click')
    expect(bridge.open).toHaveBeenCalledOnce()
  })

  it('labels unlimited token quota without presenting it as account balance', async () => {
    const snapshot = { configured: true, status: 'ready', usage: { used: 120, unlimited: true } }
    window.veilDesktop = { aiapiWallet: { get: vi.fn(async () => snapshot), refresh: vi.fn(async () => snapshot) } }
    locale.value = 'en'
    wrapper = mount(AiapiWallet)
    await flushPromises()
    await wrapper.get('.aiapi-wallet-summary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Raw key quota used: 120')
    expect(wrapper.text()).toContain('No token limit')
    expect(wrapper.find('.aiapi-account-values').exists()).toBe(false)
  })

  it('syncs wallet account values after secure sign-in and unsubscribes on unmount', async () => {
    let update
    const unsubscribe = vi.fn()
    const snapshot = { configured: true, status: 'ready', tokenMoney: { used: 400.922712, currency: 'USD' }, usage: { used: 200461356, unlimited: true }, accountStatus: 'disconnected' }
    const bridge = { get: vi.fn(async () => snapshot), refresh: vi.fn(async () => snapshot), connectAccount: vi.fn(async () => true),
      onChanged: vi.fn(fn => { update = fn; return unsubscribe }), disconnectAccount: vi.fn(async () => snapshot) }
    window.veilDesktop = { aiapiWallet: bridge }
    locale.value = 'en'
    wrapper = mount(AiapiWallet)
    await flushPromises()
    await wrapper.get('.aiapi-wallet-summary').trigger('click')
    await wrapper.get('.aiapi-connect-account').trigger('click')
    expect(bridge.connectAccount).toHaveBeenCalledOnce()
    update({ ...snapshot, accountStatus: 'ready', account: { balance: 132.46, used: 1485.54, requests: 10400, currency: 'USD' } })
    await flushPromises()
    expect(wrapper.get('.aiapi-wallet-summary').text()).toContain('$132.46')
    expect(wrapper.get('.aiapi-account-values').text()).toContain('$1,485.54')
    expect(wrapper.get('.aiapi-token-details').text()).toContain('$400.92')
    expect(wrapper.text()).not.toContain('200,461,356')
    await wrapper.get('.aiapi-disconnect-account').trigger('click')
    await flushPromises()
    expect(wrapper.find('.aiapi-account-values').exists()).toBe(false)
    wrapper.unmount(); wrapper = null
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('sends a key to the secure bridge and clears the input after saving', async () => {
    const bridge = { get: vi.fn(async () => ({ configured: false })), saveKey: vi.fn(async () => ({ configured: true })) }
    window.veilDesktop = { aiapiWallet: bridge }
    locale.value = 'en'
    wrapper = mount(AiapiWalletSettings)
    await flushPromises()
    await wrapper.get('input').setValue('synthetic-api-key')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(bridge.saveKey).toHaveBeenCalledWith('synthetic-api-key')
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).toContain('Connected')
  })
})
