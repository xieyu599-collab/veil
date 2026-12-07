import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CodexDesktopSessions from '../../components/CodexDesktopSessions.vue'
import { setLocale } from '../../i18n.js'

afterEach(() => { vi.useRealTimers(); delete window.veilDesktop })

function setup() {
  setLocale('en')
  const codexDesktop = {
    refresh: vi.fn().mockResolvedValue({ linked: true, running: false }),
    list: vi.fn().mockResolvedValue([{ id: 'thread1', runtimeId: 'runtime1', name: 'Desktop chat', workdir: 'E:/project', profile: '.codex' }]),
    link: vi.fn().mockResolvedValue({ groupId: 'linked-group' }),
  }
  window.veilDesktop = { codexDesktop }
  const wrapper = mount(CodexDesktopSessions, { props: { groupId: 'g1', busy: false } })
  return { wrapper, codexDesktop }
}

describe('Codex desktop chat linking', () => {
  it('shows the pinned relay source and loads older pages through a narrow action', async () => {
    setLocale('en')
    const earlier = vi.fn().mockResolvedValue({ linked: true, source: 'relay', hasEarlier: false })
    window.veilDesktop = { codexDesktop: {
      refresh: vi.fn().mockResolvedValue({ linked: true, running: false, source: 'relay', hasEarlier: true }), earlier,
    } }
    const wrapper = mount(CodexDesktopSessions, { props: { groupId: 'relay-chat' } })
    await flushPromises()
    expect(wrapper.text()).toContain('VS Code relay')
    expect(wrapper.text()).toContain('Auto sync')
    expect(wrapper.find('.session-toolbar button').text()).toBe('Local conversations')
    const button = wrapper.findAll('button').find(b => b.text() === 'Load earlier messages')
    expect(button).toBeTruthy()
    await button.trigger('click'); await flushPromises()
    expect(earlier).toHaveBeenCalledWith('relay-chat')
    expect(wrapper.text()).not.toContain('Load earlier messages')
    wrapper.unmount()
  })
  it('confirms local removal, supports Escape cancellation and restores removed entries', async () => {
    setLocale('en')
    const setRemoved=vi.fn().mockResolvedValue({removed:true})
    window.veilDesktop={harnessSessions:{setRemoved,refresh:vi.fn().mockResolvedValue({linked:false}),list:vi.fn().mockResolvedValue([
      {id:'native',runtimeId:'local-harness',name:'Native chat',nativeWorkspace:true,workspaceId:'w',workspaceName:'Work'},
      {id:'empty',runtimeId:'local-harness',name:'',workdir:'E:/test'},
    ])}}
    const wrapper=mount(CodexDesktopSessions,{props:{groupId:'g',serviceKey:'harnessSessions',textKey:'harnessSessions'}})
    await wrapper.get('.session-toolbar button').trigger('click');await flushPromises()
    await wrapper.get('.session-other .session-remove-action').trigger('click')
    expect(wrapper.get('.session-remove-confirm').text()).toContain('original Harness chat')
    expect(setRemoved).not.toHaveBeenCalled()
    await wrapper.get('.session-remove-confirm').trigger('keydown',{key:'Escape'})
    expect(wrapper.find('.session-remove-confirm').exists()).toBe(false)
    expect(wrapper.find('.session-picker').exists()).toBe(true)
    await wrapper.get('.session-other .session-remove-action').trigger('click')
    await wrapper.get('.session-remove-confirm button:last-child').trigger('click');await flushPromises()
    expect(setRemoved).toHaveBeenCalledWith('local-harness','empty',true)
    expect(wrapper.find('.session-other').exists()).toBe(false)
    await wrapper.get('.session-removed-filter input').setValue(true)
    expect(wrapper.get('.session-other .session-open').attributes('disabled')).toBeDefined()
    await wrapper.get('.session-other .session-remove-action').trigger('click');await flushPromises()
    expect(setRemoved).toHaveBeenLastCalledWith('local-harness','empty',false)
    expect(wrapper.get('.session-other .session-open').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
  it('groups native Harness chats and separates archived and standalone records', async () => {
    setLocale('en')
    const link = vi.fn().mockResolvedValue({ groupId: 'native-linked' })
    window.veilDesktop = { harnessSessions: { link,
      refresh: vi.fn().mockResolvedValue({ linked: false }),
      list: vi.fn().mockResolvedValue([
        { id: 'test', name: 'Test marker', workdir: 'E:/tests' },
        { id: 'session-archived', name: 'Old chat', workdir: 'E:/project', archived: true },
        { id: 'session-second', runtimeId: 'local-harness', name: 'Second', workdir: 'E:/project', nativeWorkspace: true, workspaceId: 'w1', workspaceName: 'Veil', workspaceOrder: 0, sessionOrder: 1 },
        { id: 'session-first', runtimeId: 'local-harness', name: 'First', workdir: 'E:/project', nativeWorkspace: true, workspaceId: 'w1', workspaceName: 'Veil', workspaceOrder: 0, sessionOrder: 0 },
      ]),
    } }
    const wrapper = mount(CodexDesktopSessions, { props: { groupId: 'g', serviceKey: 'harnessSessions', textKey: 'harnessSessions' } })
    await wrapper.get('.session-toolbar button').trigger('click'); await flushPromises()
    expect(wrapper.get('.session-workspace h4').text()).toBe('Veil')
    expect(wrapper.findAll('.session-workspace strong').map(row => row.text())).toEqual(['First', 'Second'])
    expect(wrapper.get('.session-other details').attributes('open')).toBeUndefined()
    expect(wrapper.get('.session-other').text()).toContain('Archived')
    await wrapper.get('.session-workspace button').trigger('click'); await flushPromises()
    expect(link).toHaveBeenCalledWith('local-harness', 'session-first')
    wrapper.unmount()
  })
  it('shows a localized unnamed chat without exposing the session ID as its title', async () => {
    setLocale('en')
    window.veilDesktop = { harnessSessions: {
      refresh: vi.fn().mockResolvedValue({ linked: false, running: false }),
      list: vi.fn().mockResolvedValue([{ id: 'private-id', runtimeId: 'local-harness', name: '', workdir: 'E:/project', profile: 'Harness', updatedAt: '2026-11-11T12:00:00Z' }]),
    } }
    const wrapper = mount(CodexDesktopSessions, { props: { groupId: 'g1', serviceKey: 'harnessSessions', textKey: 'harnessSessions' } })
    await wrapper.get('.session-toolbar button').trigger('click'); await flushPromises()
    expect(wrapper.get('.session-picker strong').text()).toBe('Untitled chat')
    expect(wrapper.get('.session-picker time').text()).toContain('11')
    setLocale('zh'); await flushPromises()
    expect(wrapper.get('.session-picker strong').text()).toBe('未命名对话')
    expect(wrapper.get('.session-picker').text()).not.toContain('private-id')
    wrapper.unmount()
  })
  it('offers a local relay continuation only for quota exhaustion and prepares it without sending', async () => {
    const { wrapper, codexDesktop } = setup()
    const result = { groupId: 'relay-group', text: 'Package the existing project', attachments: [] }
    codexDesktop.continueWithRelay = vi.fn().mockResolvedValue(result)
    codexDesktop.refresh.mockResolvedValue({ linked: true, running: false, quotaExhausted: true })
    await flushPromises()
    // Refresh after the first mounted request has resolved.
    await wrapper.get('.session-toolbar button:last-child').trigger('click')
    await flushPromises()
    expect(wrapper.get('.session-quota').text()).toContain('usage limit')
    expect(wrapper.get('.session-quota').text()).toContain('charges apply')
    await wrapper.get('.session-continue-relay').trigger('click')
    await flushPromises()
    expect(codexDesktop.continueWithRelay).toHaveBeenCalledWith('g1')
    expect(wrapper.emitted('continue-relay')).toEqual([[result]])
    await wrapper.setProps({ busy: true })
    expect(wrapper.get('.session-continue-relay').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('reports unavailable relay without changing the current conversation', async () => {
    const { wrapper, codexDesktop } = setup()
    codexDesktop.continueWithRelay = vi.fn().mockRejectedValue(new Error('LOCAL_CODEX_RELAY_UNAVAILABLE'))
    codexDesktop.refresh.mockResolvedValue({ linked: true, running: false, quotaExhausted: true })
    await flushPromises()
    await wrapper.get('.session-toolbar button:last-child').trigger('click')
    await flushPromises()
    await wrapper.get('.session-continue-relay').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.emitted('continue-relay')).toBeUndefined()
    wrapper.unmount()
  })

  it('uses the Harness service and localized labels for local Harness linking', async () => {
    setLocale('en')
    const harnessSessions = { refresh:vi.fn().mockResolvedValue({linked:false,running:false}),
      list:vi.fn().mockResolvedValue([{id:'native-chat',runtimeId:'local-harness',name:'Native Harness chat',workdir:'E:/project',profile:'Harness'}]),
      link:vi.fn().mockResolvedValue({groupId:'harness-group'}) }
    window.veilDesktop={harnessSessions}
    const wrapper=mount(CodexDesktopSessions,{props:{groupId:'g1',serviceKey:'harnessSessions',textKey:'harnessSessions'}})
    await flushPromises()
    expect(wrapper.text()).toContain('Link a local Harness chat')
    await wrapper.get('.session-toolbar button').trigger('click');await flushPromises()
    await wrapper.get('.session-picker li button').trigger('click');await flushPromises()
    expect(harnessSessions.link).toHaveBeenCalledWith('local-harness','native-chat')
    expect(wrapper.emitted('select-group')).toEqual([['harness-group']])
    wrapper.unmount()
  })
  it('lists chats, creates a link, and selects the linked group', async () => {
    const { wrapper, codexDesktop } = setup()
    await flushPromises()
    await wrapper.get('.session-toolbar button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Desktop chat')
    await wrapper.get('.session-picker li button').trigger('click')
    await flushPromises()
    expect(codexDesktop.link).toHaveBeenCalledWith('runtime1', 'thread1')
    expect(wrapper.emitted('select-group')).toEqual([['linked-group']])
    wrapper.unmount()
  })

  it('supports search and Escape dismissal', async () => {
    const { wrapper } = setup()
    await flushPromises()
    await wrapper.get('.session-toolbar button').trigger('click')
    await flushPromises()
    await wrapper.get('input').setValue('missing')
    expect(wrapper.findAll('li')).toHaveLength(0)
    await wrapper.get('input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.session-picker').exists()).toBe(false)
    wrapper.unmount()
  })

  it('refreshes when local execution ends and stops polling on unmount', async () => {
    vi.useFakeTimers()
    const { wrapper, codexDesktop } = setup()
    await flushPromises()
    await wrapper.setProps({ busy: true })
    await vi.advanceTimersByTimeAsync(5000)
    expect(codexDesktop.refresh).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ busy: false })
    await flushPromises()
    expect(codexDesktop.refresh).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(10000)
    expect(codexDesktop.refresh).toHaveBeenCalledTimes(2)
  })

  it('shows a translated native ownership error', async () => {
    const { wrapper, codexDesktop } = setup()
    await flushPromises()
    await wrapper.get('.session-toolbar button').trigger('click')
    await flushPromises()
    codexDesktop.link.mockRejectedValueOnce(new Error('LOCAL_CODEX_DESKTOP_BUSY'))
    await wrapper.get('.session-picker li button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('desktop app owns')
    wrapper.unmount()
  })
})
