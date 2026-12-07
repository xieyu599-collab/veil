import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLocale } from '../../i18n.js'
import { mountApp } from './app-test-harness.js'

let fixture
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-onboarding-seen-v1', '1')
  setLocale('en')
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { fixture?.wrapper.unmount(); delete window.veilDesktop; vi.unstubAllGlobals(); document.body.innerHTML = '' })

it('defaults Harness to native workspace and preserves drafts when switching to unified chat', async () => {
  fixture = await mountApp(({ state, bridge }) => {
    state.agents.push({ kind: 'deepseek-harness', installed: true, available: true, credentialState: 'ready' })
    for (const kind of ['deepseek-harness', 'codex']) state.groups.push({
      id: kind, name: kind, conversationType: 'direct', directAgentKind: kind, agentKinds: [kind], workdir: '', allowWrite: false,
    })
    bridge.harnessSessions = { showNative: vi.fn().mockResolvedValue({ ready: true }), hideNative: vi.fn().mockResolvedValue(),
      resizeNative: vi.fn().mockResolvedValue(), refresh: vi.fn().mockResolvedValue({ linked: true, running: false }), list: vi.fn().mockResolvedValue([]) }
    bridge.localDelivery = {}
  })
  const { wrapper, bridge } = fixture
  const select = async kind => {
    await wrapper.findAll('.direct-session-open').find(button => button.text() === kind).trigger('click')
    await flushPromises()
  }
  await select('deepseek-harness')
  expect(bridge.harnessSessions.showNative).toHaveBeenCalledOnce()
  expect(wrapper.find('.composer-box').exists()).toBe(false)
  await wrapper.get('.harness-view-toggle').trigger('click'); await flushPromises()
  expect(wrapper.find('.composer-box').exists()).toBe(true)
  expect(wrapper.find('.codex-desktop-sessions').exists()).toBe(true)
  await wrapper.get('.composer-box textarea').setValue('Keep this draft')
  await wrapper.get('.harness-view-toggle').trigger('click'); await flushPromises()
  expect(bridge.harnessSessions.showNative).toHaveBeenCalledTimes(2)
  expect(wrapper.find('.codex-desktop-sessions').exists()).toBe(false)
  expect(wrapper.find('.delivery-panel').exists()).toBe(false)
  expect(wrapper.find('.composer-box').exists()).toBe(false)
  expect(wrapper.get('.harness-memory-mode-hint').text()).toContain('Return to unified chat')
  await wrapper.get('.harness-view-toggle').trigger('click'); await flushPromises()
  expect(wrapper.get('.composer-box textarea').element.value).toBe('Keep this draft')
  await wrapper.get('.send-button').trigger('click'); await flushPromises()
  expect(bridge.localWorkspace.send).toHaveBeenCalledOnce()
  await wrapper.get('.harness-view-toggle').trigger('click'); await flushPromises()
  await select('codex')
  expect(bridge.harnessSessions.hideNative).toHaveBeenCalledTimes(3)
  expect(wrapper.find('.delivery-panel').exists()).toBe(true)
  await select('deepseek-harness')
  expect(bridge.harnessSessions.showNative).toHaveBeenCalledTimes(4)
  expect(wrapper.find('.composer-box').exists()).toBe(false)
  expect(bridge.harnessSessions.refresh).toHaveBeenCalled()
  expect(bridge.harnessSessions.list).not.toHaveBeenCalled()
  expect(bridge.localWorkspace.send).toHaveBeenCalledOnce()
})

it('places artifacts and new task in one toolbar while preserving both actions', async () => {
  fixture = await mountApp(({ state, bridge }) => {
    state.groups.push({ id: 'codex', name: 'Codex', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false })
    bridge.localDelivery = {}
    bridge.localArtifacts = { listArtifacts: vi.fn().mockResolvedValue({ artifacts: [] }) }
  })
  const { wrapper } = fixture
  await wrapper.get('.direct-session-open').trigger('click'); await flushPromises()
  expect(wrapper.findAll('.artifact-workbench-toggle')).toHaveLength(1)
  const actions = wrapper.get('.delivery-toolbar-actions')
  expect(actions.findAll('button')).toHaveLength(2)
  await actions.get('.artifact-workbench-toggle').trigger('click'); await flushPromises()
  expect(wrapper.find('.conversation-artifact-workbench').exists()).toBe(true)
  await actions.get('button:last-child').trigger('click'); await flushPromises()
  expect(wrapper.find('.delivery-brief').exists()).toBe(true)
})

it('holds delete confirmation until the native page is hidden, then restores focus and the same workspace', async () => {
  let finish
  fixture = await mountApp(({ state, bridge }) => {
    state.agents.push({ kind: 'deepseek-harness', installed: true, available: true, credentialState: 'ready' })
    state.groups.push({ id: 'harness', name: 'Harness', conversationType: 'direct', directAgentKind: 'deepseek-harness',
      agentKinds: ['deepseek-harness'], workdir: '', allowWrite: false })
    bridge.harnessSessions = { showNative: vi.fn().mockResolvedValue({ ready: true }), hideNative: vi.fn().mockResolvedValue(),
      resizeNative: vi.fn().mockResolvedValue(), suspendNative: vi.fn(() => new Promise(resolve => { finish = resolve })) }
  })
  const { wrapper, bridge } = fixture
  await wrapper.get('.direct-session-open').trigger('click'); await flushPromises()
  const trigger = wrapper.get('.sidebar-delete-control button')
  await trigger.trigger('click'); await flushPromises()
  expect(bridge.harnessSessions.suspendNative).toHaveBeenCalledOnce()
  expect(document.querySelector('.sidebar-delete-popover')).toBeNull()
  finish({ previewDataUrl: 'data:image/png;base64,AQID' }); await flushPromises()
  const popover = document.querySelector('.sidebar-delete-popover')
  expect(popover.textContent).toContain('Delete this conversation?')
  expect(document.activeElement).toBe(popover.querySelector('button'))
  popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  expect(document.activeElement).toBe(popover.querySelector('.danger-button'))
  popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises()
  expect(document.querySelector('.sidebar-delete-popover')).toBeNull()
  expect(document.activeElement).toBe(trigger.element)
  expect(bridge.harnessSessions.showNative).toHaveBeenCalledTimes(2)
  expect(bridge.localWorkspace.deleteGroup).not.toHaveBeenCalled()
  expect(bridge.localWorkspace.send).not.toHaveBeenCalled()
})
