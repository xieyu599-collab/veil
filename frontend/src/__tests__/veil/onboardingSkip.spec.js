import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../../i18n.js'
import { deferred, mountApp } from './app-test-harness.js'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-theme', 'light')
  setLocale('en')
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.veilDesktop
  document.body.className = ''
  document.body.innerHTML = ''
})

describe('first-run onboarding', () => {
  it('loads local Agents during the brand animation, then allows skipping first-run onboarding', async () => {
    vi.spyOn(window.history, 'back').mockImplementation(() => {})
    const pendingDetection = deferred()
    const { wrapper } = await mountApp(({ bridge }) => {
      bridge.localWorkspace.refreshAgents.mockReturnValueOnce(pendingDetection.promise)
    })

    expect(wrapper.get('.startup-splash').text()).toContain('Loading your local Agents')
    expect(wrapper.get('.sidebar').attributes()).toHaveProperty('inert')
    expect(wrapper.find('.onboarding-dialog').exists()).toBe(false)
    pendingDetection.resolve(undefined)
    await flushPromises()
    expect(wrapper.find('.agent-discovery-overlay').exists()).toBe(false)
    const skip = wrapper.get('.onboarding-skip')
    expect(skip.text()).toBe('Skip')
    await skip.trigger('click')
    await flushPromises()

    expect(wrapper.find('.onboarding-dialog').exists()).toBe(false)
    expect(localStorage.getItem('veil-onboarding-seen-v1')).toBe('1')
    expect(wrapper.get('.sidebar').attributes()).not.toHaveProperty('inert')
    wrapper.unmount()
  })

  it('moves between slides with the arrow keys', async () => {
    const { wrapper } = await mountApp()
    const dialog = wrapper.get('.onboarding-dialog')
    expect(wrapper.findAll('.onboarding-dot')).toHaveLength(4)

    await dialog.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.findAll('.onboarding-dot')[1].attributes('aria-current')).toBe('step')
    await dialog.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.findAll('.onboarding-dot')[0].attributes('aria-current')).toBe('step')
    // The first slide is the floor.
    await dialog.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.findAll('.onboarding-dot')[0].attributes('aria-current')).toBe('step')
    for (let index = 0; index < 5; index++) await dialog.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.findAll('.onboarding-dot')[3].attributes('aria-current')).toBe('step')
    expect(wrapper.find('.work-preferences').exists()).toBe(false)
    expect(wrapper.get('.onboarding-slide img').attributes('src')).toContain('auto-discussion-v2.png')
    wrapper.unmount()
  })
})
