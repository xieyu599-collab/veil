import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationDeliveryPanel from '../../components/ConversationDeliveryPanel.vue'
import ConversationProgress from '../../components/ConversationProgress.vue'
import { setLocale } from '../../i18n.js'
import { chooseSelect } from './select-test-helpers.js'

const task = () => ({ id: 'task-1', groupId: 'group-1', brief: { title: 'Brief', goal: 'Report progress', output: 'A report', outputKind: 'text', criteria: ['Sources cited'] }, attempts: [{ runId: 'run-1' }], revision: null, versions: [{ id: 'version-1', responses: [{ messageId: 'answer-1', content: '**Final report**' }], attachments: [], checks: ['pending'], notes: '', acceptedAt: '' }] })
let api
const mountPanel = (props = {}) => mount(ConversationDeliveryPanel, { props: { groupId: 'group-1', tasks: [task()], ...props } })
const button = (wrapper, text) => wrapper.findAll('button').find(item => item.text() === text)

beforeEach(() => {
  setLocale('en')
  api = { save: vi.fn(async () => ({ taskId: 'task-new' })), review: vi.fn(async () => {}), revise: vi.fn(async () => {}), export: vi.fn(async () => ({ saved: true })) }
  window.veilDesktop = { localDelivery: api }
})
afterEach(() => { delete window.veilDesktop; vi.restoreAllMocks() })

describe('conversation delivery', () => {
  it('creates a task and binds only its next send, including after selecting an existing task', async () => {
    const wrapper = mountPanel()
    await chooseSelect(wrapper.get('.delivery-toolbar .quiet-select'), 'task-1')
    await button(wrapper, 'New task').trigger('click')
    expect(wrapper.find('.delivery-brief').exists()).toBe(true)
    await button(wrapper, 'Use project brief example').trigger('click')
    await wrapper.get('.delivery-brief').trigger('submit')
    await flushPromises()
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'group-1', brief: expect.objectContaining({ language: 'en', criteria: expect.any(Array) }) }))
    expect(wrapper.emitted('bind').at(-1)).toEqual(['task-new'])
    wrapper.unmount()
  })

  it('loads bound tasks without clearing the binding and renders previews only when open', async () => {
    const wrapper = mountPanel({ boundTaskId: 'task-1' })
    await flushPromises()
    expect(wrapper.emitted('bind')).toBeUndefined()
    expect(wrapper.find('.delivery-checks').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'MarkdownMessage' }).exists()).toBe(false)
    const preview = wrapper.get('.delivery-preview')
    preview.element.open = true
    await preview.trigger('toggle')
    expect(wrapper.findComponent({ name: 'MarkdownMessage' }).exists()).toBe(true)
    await wrapper.get('.delivery-panel').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.delivery-content').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps unsaved review across unrelated snapshots and sends exact acceptance checks', async () => {
    const wrapper = mountPanel({ boundTaskId: 'task-1' })
    await chooseSelect(wrapper.get('.delivery-checks .quiet-select'), 'met')
    await wrapper.setProps({ tasks: [task()] })
    expect(wrapper.get('.delivery-checks .quiet-select').attributes('data-value')).toBe('met')
    expect(wrapper.get('.delivery-toolbar .quiet-select').element.disabled).toBe(true)
    expect(button(wrapper, 'Export Markdown').element.disabled).toBe(true)
    await button(wrapper, 'Accept this version').trigger('click')
    await flushPromises()
    expect(api.review).toHaveBeenCalledWith({ taskId: 'task-1', versionId: 'version-1', checks: ['met'], notes: '', accept: true })
    wrapper.unmount()
  })

  it('requires an actual file for file deliverables and binds saved revisions', async () => {
    const item = task()
    item.brief.outputKind = 'files'
    item.versions[0].checks = ['met']
    const wrapper = mountPanel({ tasks: [item], boundTaskId: 'task-1' })
    expect(button(wrapper, 'Accept this version').element.disabled).toBe(true)
    await wrapper.get('.delivery-revision textarea').setValue('Add the missing file')
    await wrapper.get('.delivery-revision').trigger('submit')
    await flushPromises()
    expect(api.revise).toHaveBeenCalledWith({ taskId: 'task-1', baseVersionId: 'version-1', note: 'Add the missing file' })
    expect(wrapper.emitted('bind').at(-1)).toEqual(['task-1'])
    wrapper.unmount()
  })

  it('keeps failures visible and excludes tasks belonging to other conversations', async () => {
    const wrapper = mountPanel({ tasks: [{ ...task(), groupId: 'other' }], boundTaskId: 'task-1' })
    expect(wrapper.find('.delivery-checks').exists()).toBe(false)
    await button(wrapper, 'New task').trigger('click')
    await button(wrapper, 'Use project brief example').trigger('click')
    api.save.mockRejectedValueOnce(new Error('Save failed'))
    await wrapper.get('.delivery-brief').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy()
    expect(wrapper.find('.delivery-brief').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('conversation progress', () => {
  it('prioritizes human requests and counts the latest turn per participant', async () => {
    const wrapper = mount(ConversationProgress, { props: { run: {}, active: true, kinds: ['codex', 'hermes'], agents: [{ kind: 'codex', status: 'completed' }, { kind: 'codex', status: 'running' }, { kind: 'hermes', status: 'completed' }], gates: [{ gateId: 'gate-1' }], statusLabel: value => value } })
    expect(wrapper.get('.progress-count').text()).toBe('1/2 Agent turns complete')
    expect(wrapper.get('strong').text()).toBe('1 item(s) need your input')
    expect(wrapper.attributes('data-state')).toBe('waiting')
    await wrapper.get('.progress-details').trigger('click')
    expect(wrapper.emitted('open-details')).toHaveLength(1)
    wrapper.unmount()
  })
})
