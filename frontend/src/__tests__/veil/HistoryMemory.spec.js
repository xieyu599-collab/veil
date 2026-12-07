import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import HistoryMemory from '../../components/HistoryMemory.vue'
import { setLocale } from '../../i18n.js'

const hit = { id: 'chunk', hash: 'fingerprint', groupId: 'origin', title: 'Arm',
  messageId: 'source', start: 0, createdAt: '2026-11-29', role: 'user', text: 'ESP32 confirmed' }
function fixture(searchHistory = vi.fn(async () => [hit])) {
  setLocale('en')
  const wrapper = mount(HistoryMemory, { props: {
    workspace: { searchHistory }, groups: [{ id: 'origin', name: 'Arm' }],
    draft: 'ESP32', 'onUpdate:context': value => wrapper.setProps({ context: value }),
  } })
  return { wrapper, searchHistory }
}
async function enable(wrapper) {
  const panel = wrapper.get('details')
  panel.element.open = true
  await wrapper.get('.history-manual-enable').setValue(true)
  await wrapper.get('fieldset input').setValue(true)
}

describe('history permissions and previews', () => {
  it('temporarily skips history without changing global settings', async () => {
    const { wrapper } = fixture()
    await wrapper.get('.history-skip-once').setValue(true)
    await flushPromises()
    expect(wrapper.props('context')).toBe(false)
    expect(wrapper.get('.history-manual-enable').element.disabled).toBe(true)
    await wrapper.get('.history-skip-once').setValue(false)
    await flushPromises()
    expect(wrapper.props('context')).toBeNull()
    wrapper.unmount()
  })
  it('shows global automatic recall without requiring a per-conversation source selection', async () => {
    setLocale('en')
    const workspace = { getHistorySettings: vi.fn(async () => ({ groupId: 'destination', enabled: false,
      groupIds: [], globalEnabled: true, globalExcluded: false })) }
    const wrapper = mount(HistoryMemory, { props: { workspace, groupId: 'destination', groups: [] } })
    await flushPromises()
    expect(wrapper.get('summary').text()).toContain('Automatic recall on')
    expect(wrapper.text()).toContain('Global automatic memory is enabled')
    expect(wrapper.find('.history-automatic').exists()).toBe(false)
    wrapper.unmount()
  })
  it('loads per-conversation automatic scope and persists explicit changes', async () => {
    const settings = { groupId: 'destination', enabled: true, groupIds: ['origin'] }
    const workspace = {
      getHistorySettings: vi.fn(async () => settings),
      saveHistorySettings: vi.fn(async input => input),
    }
    const wrapper = mount(HistoryMemory, { props: {
      workspace, groupId: 'destination', groups: [{ id: 'origin', name: 'Arm' }],
    } })
    await flushPromises()
    expect(workspace.getHistorySettings).toHaveBeenCalledWith('destination')
    expect(wrapper.get('.history-automatic input').element.checked).toBe(true)
    await wrapper.get('.history-automatic input').setValue(false)
    expect(wrapper.text()).toContain('Unsaved settings')
    await wrapper.get('.history-automatic button').trigger('click')
    await flushPromises()
    expect(workspace.saveHistorySettings).toHaveBeenCalledWith({ ...settings, enabled: false })
    expect(wrapper.get('summary').text()).not.toContain('Automatic recall on')
    wrapper.unmount()
  })
  it('requires opt-in and a selected scope, sends references only, and revokes on disable', async () => {
    const { wrapper, searchHistory } = fixture()
    expect(searchHistory).not.toHaveBeenCalled()
    expect(wrapper.find('form').exists()).toBe(false)
    await enable(wrapper)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(searchHistory).toHaveBeenCalledWith({ groupIds: ['origin'], query: 'ESP32' })
    expect(wrapper.get('article').text()).toContain('ESP32 confirmed')
    await wrapper.get('article input').setValue(true)
    await flushPromises()
    expect(wrapper.props('context')).toEqual({ groupIds: ['origin'], references: [{ id: hit.id, hash: hit.hash }] })
    await wrapper.get('.history-manual-enable').setValue(false)
    await flushPromises()
    expect(wrapper.props('context')).toBeNull()
    await wrapper.get('details').trigger('keydown', { key: 'Escape' })
    expect(wrapper.get('details').element.open).toBe(false)
    wrapper.unmount()
  })

  it('discards a search that returns after its permission scope was revoked', async () => {
    let finish
    const { wrapper } = fixture(() => new Promise(resolve => { finish = resolve }))
    await enable(wrapper)
    await wrapper.get('form').trigger('submit')
    await wrapper.get('fieldset input').setValue(false)
    finish([hit])
    await flushPromises()
    expect(wrapper.find('article').exists()).toBe(false)
    expect(wrapper.props('context')).toBeNull()
    wrapper.unmount()
  })
})
