import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import SshTerminalPane from '../../components/SshTerminalPane.vue'
import SshTerminalWindow from '../../components/SshTerminalWindow.vue'
import { setLocale } from '../../i18n.js'

const xterm = vi.hoisted(() => ({ instances: [] }))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor() {
      this.cols = 80; this.rows = 24
      this.parser = { registerOscHandler: vi.fn() }
      this.write = vi.fn((_text, callback) => callback?.())
      this.focus = vi.fn(); this.dispose = vi.fn()
      xterm.instances.push(this)
    }
    loadAddon() {}
    open() {}
    onData(callback) { this.input = callback; return { dispose: vi.fn() } }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

let api, listener, wrapper
beforeEach(() => {
  setLocale('en')
  xterm.instances.length = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  api = {
    onEvent: vi.fn(callback => { listener = callback; return vi.fn() }),
    start: vi.fn().mockResolvedValue(true), input: vi.fn().mockResolvedValue(true),
    resize: vi.fn().mockResolvedValue(true), acknowledge: vi.fn().mockResolvedValue(true),
    create: vi.fn().mockResolvedValue({ id: 'tab1', serverId: 'server1', label: 'Server' }),
    close: vi.fn().mockResolvedValue(true),
  }
  window.veilDesktop = { sshTerminal: api }
})
afterEach(() => {
  wrapper?.unmount(); wrapper = null
  delete window.veilDesktop
  vi.unstubAllGlobals()
})

describe('SSH terminal event ordering', () => {
  it('preserves an active event that arrives before start resolves', async () => {
    api.start.mockImplementation(async () => { listener({ id: 'tab1', type: 'state', state: 'active' }); return true })
    wrapper = mount(SshTerminalPane, { props: { id: 'tab1', active: true } })
    await flushPromises()
    expect(wrapper.emitted('state')).toEqual([['connecting'], ['active']])
    expect(api.start).toHaveBeenCalledWith('tab1', 80, 24)
  })

  it('preserves failure before start resolves and ignores duplicate end events', async () => {
    api.start.mockImplementation(async () => { listener({ id: 'tab1', type: 'exit', exitCode: 255, reason: 'AUTH' }); return true })
    wrapper = mount(SshTerminalPane, { props: { id: 'tab1', active: true } })
    await flushPromises()
    listener({ id: 'tab1', type: 'exit', exitCode: 255, reason: 'AUTH' })
    expect(wrapper.emitted('state')).toEqual([['connecting'], ['closed']])
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('error')[0][0]).toContain('SSH authentication failed')
    expect(xterm.instances[0].write).toHaveBeenCalledWith(expect.stringContaining('SSH authentication failed'))
  })

  it.each([
    ['HOST_KEY', 'Server identity verification failed'], ['NETWORK', 'server could not be reached'],
    ['IDENTITY', 'private key could not be read'], ['CONFIG', 'SSH configuration is invalid'],
    ['UNKNOWN', 'SSH session ended unexpectedly'],
  ])('shows the translated %s reason', async (reason, expected) => {
    wrapper = mount(SshTerminalPane, { props: { id: 'tab1', active: true } })
    await flushPromises()
    listener({ id: 'tab1', type: 'exit', exitCode: 255, reason })
    expect(wrapper.emitted('error')[0][0]).toContain(expected)
  })

  it('does not turn a normal logout into an error', async () => {
    wrapper = mount(SshTerminalPane, { props: { id: 'tab1', active: true } })
    await flushPromises()
    listener({ id: 'tab1', type: 'exit', exitCode: 0 })
    expect(wrapper.emitted('error')).toBeUndefined()
    expect(xterm.instances[0].write).toHaveBeenCalledWith(expect.stringContaining('Remote session ended (code 0)'))
  })

  it('hides raw local process errors behind a launch message', async () => {
    api.start.mockRejectedValue(new Error('SSH_TERMINAL_LAUNCH_DENIED private-local-path'))
    wrapper = mount(SshTerminalPane, { props: { id: 'tab1', active: true } })
    await flushPromises()
    expect(wrapper.emitted('state').at(-1)).toEqual(['closed'])
    expect(wrapper.emitted('error')[0][0]).toContain('system denied')
    expect(wrapper.emitted('error')[0][0]).not.toContain('private-local-path')
  })
})

const PaneStub = defineComponent({ props: ['id', 'active'], emits: ['state', 'error'], template: '<div />' })
async function mountWindow(props = {}) {
  wrapper = mount(SshTerminalWindow, { props: { serverId: 'server1', ...props }, global: { stubs: { SshTerminalPane: PaneStub, SftpFilesPane: true } } })
  await flushPromises()
  return wrapper
}

describe('SSH terminal tabs', () => {
  it('shows the terminal connection state without starting SSH until explicitly connected', async () => {
    await mountWindow({ autoConnect: false, serverLabel: 'Build server' })
    expect(api.create).not.toHaveBeenCalled()
    expect(wrapper.get('.ssh-empty').text()).toContain('Build server')
    expect(wrapper.get('.ssh-connection-state').text()).toBe('Not connected')
    await wrapper.get('.ssh-open-button').trigger('click'); await flushPromises()
    expect(api.create).toHaveBeenCalledWith('server1')
    wrapper.getComponent(PaneStub).vm.$emit('state', 'active'); await nextTick()
    expect(wrapper.get('.ssh-connection-state').text()).toBe('Connected')
    await wrapper.get('.ssh-disconnect').trigger('click'); await flushPromises()
    expect(api.close).toHaveBeenCalledWith('tab1')
    expect(wrapper.find('.ssh-empty').exists()).toBe(true)
  })

  it('loads files on demand, preserves each server pane across tabs and supports keyboard resizing', async () => {
    window.veilDesktop.sftp = {}
    await mountWindow()
    expect(wrapper.find('sftp-files-pane-stub').exists()).toBe(false)
    await wrapper.get('.ssh-files-toggle').trigger('click'); await flushPromises()
    expect(wrapper.findAll('sftp-files-pane-stub')).toHaveLength(1)
    await wrapper.get('.ssh-splitter').trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.attributes('style')).toContain('--files-width: 30%')
    api.create.mockResolvedValueOnce({ id: 'tab2', serverId: 'server2', label: 'Other' })
    await wrapper.setProps({ serverId: 'server2' }); await flushPromises()
    expect(wrapper.findAll('sftp-files-pane-stub')).toHaveLength(2)
    expect(wrapper.findAll('sftp-files-pane-stub')[0].element.style.display).toBe('none')
    await wrapper.findAll('.ssh-tab-select')[0].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('sftp-files-pane-stub')[0].element.style.display).not.toBe('none')
    await wrapper.get('.ssh-files-toggle').trigger('click')
    expect(wrapper.findAll('sftp-files-pane-stub')).toHaveLength(2)
    expect(wrapper.findAll('sftp-files-pane-stub').every(pane => pane.element.style.display === 'none')).toBe(true)
  })

  it('reconnects only closed sessions and releases the old session before replacement', async () => {
    await mountWindow()
    expect(wrapper.find('footer button').exists()).toBe(false)
    wrapper.getComponent(PaneStub).vm.$emit('state', 'closed')
    await nextTick()
    let release
    api.close.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const reconnect = wrapper.get('footer button')
    await reconnect.trigger('click')
    await reconnect.trigger('click')
    expect(api.close).toHaveBeenCalledTimes(1)
    expect(api.create).toHaveBeenCalledTimes(1)
    expect(reconnect.element.disabled).toBe(true)
    api.create.mockResolvedValueOnce({ id: 'tab2', serverId: 'server1', label: 'Server' })
    release(true)
    await flushPromises()
    expect(api.create).toHaveBeenCalledTimes(2)
    expect(wrapper.getComponent(PaneStub).props('id')).toBe('tab2')
    expect(wrapper.find('footer button').exists()).toBe(false)
  })

  it('reuses a server’s existing terminal when switching back, keeping the toolbar selection aligned', async () => {
    await mountWindow()
    api.create.mockResolvedValueOnce({ id: 'tab2', serverId: 'server2', label: 'Other' })
    await wrapper.setProps({ serverId: 'server2' }); await flushPromises()
    await wrapper.setProps({ serverId: 'server1' }); await flushPromises()
    expect(api.create).toHaveBeenCalledTimes(2)
    await wrapper.findAll('.ssh-tab-select')[1].trigger('click')
    expect(wrapper.emitted('select-server').at(-1)).toEqual(['server2'])
  })

  it('keeps failures with their session instead of showing them on other tabs', async () => {
    await mountWindow()
    wrapper.getComponent(PaneStub).vm.$emit('error', 'First session failed')
    await nextTick()
    api.create.mockResolvedValueOnce({ id: 'tab2', serverId: 'server1', label: 'Second server' })
    await wrapper.get('.ssh-workbench-header .secondary-button').trigger('click')
    await flushPromises()
    const sessions = wrapper.findAll('.ssh-session')
    expect(sessions[0].isVisible()).toBe(false)
    expect(sessions[0].text()).toContain('First session failed')
    expect(sessions[1].isVisible()).toBe(true)
    expect(sessions[1].text()).not.toContain('First session failed')
  })

  it('releases a session created after the workbench was closed', async () => {
    let complete
    api.create.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    await mountWindow()
    wrapper.unmount(); wrapper = null
    complete({ id: 'late', serverId: 'server1', label: 'Server' })
    await flushPromises()
    expect(api.close).toHaveBeenCalledWith('late')
  })
})
