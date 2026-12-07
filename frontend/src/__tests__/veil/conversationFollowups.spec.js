import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Followups from '../../components/ConversationFollowups.vue'
import { useConversationExecution } from '../../composables/useConversationExecution.js'
import { setLocale } from '../../i18n.js'
beforeEach(() => setLocale('en'))

describe('pending conversation messages', () => {
  it('allows taking back and cancelling a message without showing an active submission twice', async () => {
    const cancel = vi.fn(async () => ({ text: 'Next question', attachments: [] }))
    const wrapper = mount(Followups, { props: { cancel, items: [
      { id: 'one', status: 'queued', text: 'Next question', attachments: [] },
      { id: 'two', status: 'sending', text: 'Already dispatched', attachments: [] }] } })
    expect(wrapper.text()).not.toContain('Already dispatched')
    await wrapper.get('[aria-label="Take back to edit"]').trigger('click'); await flushPromises()
    expect(cancel).toHaveBeenCalledWith('one', true)
    expect(wrapper.emitted('edit')[0][0].text).toBe('Next question')
    await wrapper.get('[aria-label="Cancel pending message"]').trigger('click'); await flushPromises()
    expect(cancel).toHaveBeenLastCalledWith('one', false)
    wrapper.unmount()
  })

  it('queues a follow-up while the original send is still pending and preserves a newer draft', async () => {
    let accept
    const input = { activeGroup: ref({ id: 'group', conversationType: 'direct', directAgentKind: 'workbuddy' }),
      activeRun: ref({ runId: 'run', agentRuns: [] }), workspace: ref({ enqueue: vi.fn(() => new Promise(resolve => { accept = resolve })), get: vi.fn(async () => ({})) }),
      draft: ref('Next question'), historyContext: ref({ groupIds: ['origin'], references: [{ id: 'chunk', hash: 'fingerprint' }] }),
      composerAttachments: ref([]), sendingGroupIds: ref(new Set(['group'])), importingAttachment: ref(false),
      composerContextVersion: ref(0), composerTargetsReady: ref(true), composerTargetKinds: ref(['workbuddy']), composerAttachmentSupported: ref(true),
      composerMode: ref('manual'), composerSkippedKinds: ref([]), readyAgentKinds: ref(new Set(['workbuddy'])), maxRounds: ref(1), unlimitedRounds: ref(false),
      roundSettingsOpen: ref(false), snapshot: ref({}), normalizeSnapshot: value => value, showError: vi.fn(), notify: vi.fn(), t: value => value,
      captureComposerContext: () => ({ draft: input.draft.value }), clearComposerContext: () => { input.draft.value = '' },
      serializeComposerContext: () => ({ mentionedAgentKinds: [], skillHints: [], knowledgeBaseHints: [] }), safeAttachmentPayload: value => value }
    const execution = useConversationExecution(input), pending = execution.sendMessage()
    expect(input.workspace.value.enqueue).toHaveBeenCalledWith(expect.objectContaining({ text: 'Next question', targetKinds: ['workbuddy'] }), 'run')
    expect(input.workspace.value.enqueue.mock.calls[0][0].historyContext)
      .toEqual({ groupIds: ['origin'], references: [{ id: 'chunk', hash: 'fingerprint' }] })
    expect(input.draft.value).toBe('')
    input.draft.value = 'Another draft'; accept('followup'); await pending
    expect(input.historyContext.value).toBeNull()
    expect(input.draft.value).toBe('Another draft')
    expect(execution.queuingMessage.value).toBe(false)
    expect(input.sendingGroupIds.value.has('group')).toBe(true)
  })

  it('keeps a taken-back message in its original conversation when a user switches during the request', async () => {
    const input = { activeGroup: ref({ id: 'other' }), activeRun: ref(null), workspace: ref({}),
      draft: ref('Other conversation draft'), composerAttachments: ref([]), snapshot: ref({}),
      captureComposerContext: () => ({ selectedAgentKinds: [], selectedSkills: [], selectedKnowledgeBases: [] }),
      restoreComposerContext: value => { input.draft.value = value.draft } }
    const execution = useConversationExecution(input)
    execution.editFollowup({ groupId: 'original', text: 'Recovered question', attachments: [], targetKinds: ['workbuddy'] })
    expect(input.draft.value).toBe('Other conversation draft')
    input.draft.value = ''; input.activeGroup.value = { id: 'original' }
    await flushPromises()
    expect(input.draft.value).toBe('Recovered question')
  })
})
