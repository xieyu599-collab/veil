import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationHeader from '../../components/ConversationHeader.vue'
import { setLocale, t } from '../../i18n.js'

beforeEach(() => setLocale('en'))
function fixture() {
  const activeGroup = ref({ id: 'first', conversationType: 'direct', directAgentKind: 'deepseek-harness', agentKinds: ['deepseek-harness'], allowWrite: false, workdir: '' })
  const controller = { activeGroup, activeDirectAgent: ref({ kind: 'deepseek-harness', ready: true }),
    agentImageLabel: () => 'Images supported', agentSkillLabel: () => '5 local skills',
    conversationPermissionLabel: group => group.allowWrite ? 'Write enabled' : 'Read only',
    groupName: () => 'DeepSeek Harness', compactPath: () => 'Workspace', inlineTitleEditing: ref(false), inlineTitleDraft: ref(''),
    saving: ref(false), theme: ref('dark'), t,
    beginInlineTitleEdit: vi.fn(), cancelInlineTitleEdit: vi.fn(), saveInlineTitle: vi.fn(), openGroupSettings: vi.fn(),
  }
  return { wrapper: mount(ConversationHeader, { props: { controller } }), activeGroup }
}
describe('compact conversation header', () => {
  it('offers an explicit native switch and prevents switching while a send is active', async () => {
    const { wrapper } = fixture()
    await wrapper.setProps({ harnessMode: 'chat' })
    expect(wrapper.get('.conversation-capabilities').text()).toContain('Unified chat')
    await wrapper.get('.harness-view-toggle').trigger('click')
    expect(wrapper.emitted('harness-mode')).toEqual([['native']])
    await wrapper.setProps({ harnessMode: 'native', harnessBusy: true })
    expect(wrapper.get('.harness-view-toggle').element.disabled).toBe(true)
    await wrapper.get('.harness-view-toggle').trigger('click')
    expect(wrapper.emitted('harness-mode')).toHaveLength(1)
    wrapper.unmount()
  })
  it('keeps permission visible and capabilities folded, supports Escape and resets on conversation changes', async () => {
    const { wrapper, activeGroup } = fixture()
    expect(wrapper.get('.conversation-permission').text()).toBe('Read only')
    expect(wrapper.find('.conversation-capabilities > .meta-separator').exists()).toBe(false)
    const details = wrapper.get('details')
    expect(details.element.open).toBe(false)
    details.element.open = true
    expect(wrapper.get('.conversation-session-facts').text()).toContain('5 local skills')
    await details.trigger('keydown', { key: 'Escape' })
    expect(details.element.open).toBe(false)
    details.element.open = true
    activeGroup.value = { ...activeGroup.value, id: 'next', allowWrite: true }
    await wrapper.vm.$nextTick()
    expect(wrapper.get('details').element.open).toBe(false)
    expect(wrapper.get('.conversation-permission').text()).toBe('Write enabled')
    setLocale('zh');await wrapper.vm.$nextTick()
    expect(wrapper.get('summary').text()).toBe('会话详情')
    wrapper.unmount()
  })
})
