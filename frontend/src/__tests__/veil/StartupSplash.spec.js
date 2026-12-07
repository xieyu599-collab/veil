import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StartupSplash from '../../components/StartupSplash.vue'
import { setLocale } from '../../i18n.js'

beforeEach(() => {
  vi.useFakeTimers()
  setLocale('en')
})
afterEach(() => vi.useRealTimers())

describe('startup waiting controls', () => {
  const mountSplash = props => mount(StartupSplash, { props })

  it('shows the original abstract startup scene without loading a user photo', async () => {
    const wrapper = mountSplash({ discovering: true })
    expect(wrapper.find('.startup-ambient').exists()).toBe(true)
    expect(wrapper.get('img.startup-mark').attributes('src')).toBe('./logos/veil-mark-dark.svg')
    expect(wrapper.find('.startup-sweep').exists()).toBe(true)
    expect(wrapper.findAll('.startup-particle')).toHaveLength(4)
    expect(wrapper.get('.startup-progress').attributes('aria-hidden')).toBe('true')
    wrapper.unmount()
  })

  it('keeps local state loading protected and offers entry if Agent detection takes longer', async () => {
    const onContinue = vi.fn()
    const wrapper = mountSplash({ canContinue: false, onContinue })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('continue')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(8000)
    expect(wrapper.find('.startup-continue').exists()).toBe(false)
    await wrapper.setProps({ canContinue: true, discovering: true })
    expect(wrapper.text()).toContain('Loading your local Agents')
    await wrapper.get('.startup-continue').trigger('click')
    expect(onContinue).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onContinue).toHaveBeenCalledTimes(1)
  })

  it('only reveals the entry button after a real wait and cancels its timer on unmount', async () => {
    const wrapper = mountSplash({ canContinue: true, discovering: true })
    await vi.advanceTimersByTimeAsync(7999)
    expect(wrapper.find('.startup-continue').exists()).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('continue')).toHaveLength(1)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
