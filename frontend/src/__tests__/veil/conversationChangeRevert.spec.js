import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationChangeSummary from '../../components/ConversationChangeSummary.vue'
import { setLocale } from '../../i18n.js'

beforeEach(() => setLocale('en'))
const patch = 'diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-before\n+after\n'
function fixture(revertChange = vi.fn(async () => true), allowRevert = true) {
  const api = {
    revertChange,
    listArtifacts: vi.fn(async () => [{ artifactId: 'artifact-test', type: 'diff', name: 'workspace-changes.patch', producedBy: { runId: 'run-test', agentRunId: 'agent-test' } }]),
    previewArtifact: vi.fn(async () => ({ preview: { status: 'ready', content: patch } })),
  }
  const wrapper = mount(ConversationChangeSummary, { props: { api, groupId: 'group-test', allowRevert,
    message: { trace: { runId: 'run-test', agentRunId: 'agent-test', context: { outcomeRefs: { artifactIds: ['artifact-test'] } } } },
  } })
  return { wrapper, api }
}
describe('turn file undo', () => {
  it('shows the first three files immediately and expands the remaining files', async () => {
    const {wrapper,api}=fixture()
    api.previewArtifact.mockResolvedValue({preview:{status:'ready',content:Array.from({length:5},(_,i)=>patch.replaceAll('app.js',`file-${i}.js`)).join('\n')}})
    await wrapper.setProps({groupId:'group-next'});await flushPromises()
    expect(wrapper.findAll('.change-summary-files li')).toHaveLength(3)
    expect(wrapper.find('.change-summary-diff').exists()).toBe(false)
    await wrapper.get('.change-summary-more').trigger('click')
    expect(wrapper.findAll('.change-summary-files li')).toHaveLength(5)
    await wrapper.findAll('.change-summary-files button')[1].trigger('click')
    expect(wrapper.get('.change-summary-diff').text()).toContain('file-1.js')
    wrapper.unmount()
  })
  it('includes a captured ZIP but excludes synthetic conclusions and unrelated turns', async () => {
    const {wrapper,api}=fixture()
    api.listArtifacts.mockResolvedValue([
      {artifactId:'zip',type:'bundle',name:'draft.zip',locationPath:'draft.zip',producedBy:{runId:'run-test',agentRunId:'agent-test'}},
      {artifactId:'conclusion',type:'document',name:'claude-conclusion.txt',producedBy:{runId:'run-test',agentRunId:'agent-test'}},
      {artifactId:'other',type:'document',locationPath:'other.docx',producedBy:{runId:'another-run',agentRunId:'agent-test'}},
    ])
    await wrapper.setProps({message:{trace:{runId:'run-test',agentRunId:'agent-test',context:{outcomeRefs:{artifactIds:['zip','conclusion','other']}}}}})
    await flushPromises()
    expect(wrapper.get('.change-summary-files').text()).toContain('draft.zip')
    expect(wrapper.text()).not.toContain('claude-conclusion')
    expect(wrapper.text()).not.toContain('other.docx')
    expect(wrapper.find('.change-summary-totals').exists()).toBe(false)
    await wrapper.get('.change-summary-files button').trigger('click')
    expect(wrapper.text()).not.toContain('Undo this file')
    expect(wrapper.text()).toContain('No text diff')
    wrapper.unmount()
  })
  it('uses the selected trusted artifact and disables the button after success', async () => {
    const { wrapper, api } = fixture()
    await flushPromises()
    await wrapper.get('.change-summary-toggle').trigger('click')
    const button = wrapper.findAll('button').find(item => item.text().includes('Undo this file'))
    await button.trigger('click')
    await flushPromises()
    expect(api.revertChange).toHaveBeenCalledWith('group-test', 'artifact-test', 'app.js')
    expect(button.text()).toBe('Undone')
    expect(button.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('shows a conflict and keeps the diff available', async () => {
    const { wrapper } = fixture(vi.fn(async () => { throw new Error('LOCAL_CHANGE_CONFLICT') }))
    await flushPromises()
    await wrapper.get('.change-summary-toggle').trigger('click')
    await wrapper.findAll('button').find(item => item.text().includes('Undo this file')).trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Could not undo')
    expect(wrapper.get('.change-summary-diff').text()).toContain('+after')
    wrapper.unmount()
  })

  it('keeps undo unavailable when workspace writes are disabled or a run is active', async () => {
    const { wrapper } = fixture(undefined, false)
    await flushPromises()
    await wrapper.get('.change-summary-toggle').trigger('click')
    expect(wrapper.text()).not.toContain('Undo this file')
    wrapper.unmount()
  })
})
