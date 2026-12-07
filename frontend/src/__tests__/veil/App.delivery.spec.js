import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../../i18n.js'
import * as markdown from '../../markdown.js'
import { mountApp } from './app-test-harness.js'
import { chooseSelect } from './select-test-helpers.js'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-onboarding-seen-v1', '1')
  setLocale('en')
})
afterEach(() => {
  delete window.veilDesktop
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function setup() {
  const fixture = await mountApp(({ bridge, state }) => {
    state.groups.push({ id: 'direct-task', conversationType: 'direct', directAgentKind: 'codex', name: 'Codex', agentKinds: ['codex'], workdir: '/tmp/workspace', allowWrite: false, createdAt: '2026-07-29T08:00:00Z' })
    state.deliveryTasks = [{ id: 'task-1', groupId: 'direct-task', brief: { title: 'Report', goal: 'Report progress', output: 'A report', outputKind: 'text', criteria: ['Sources cited'] }, attempts: [], versions: [], revision: null }]
    bridge.localDelivery = {}
  })
  await fixture.wrapper.get('.direct-session-open').trigger('click')
  await chooseSelect(fixture.wrapper.get('.delivery-toolbar .quiet-select'), 'task-1')
  await fixture.wrapper.get('.delivery-actions button').trigger('click')
  return fixture
}

describe('delivery task sends', () => {
  it('keeps historical Markdown cached when a runtime snapshot updates the live reply', async () => {
    const parse = vi.spyOn(markdown, 'renderMarkdown')
    const fixture = await setup()
    fixture.state.messages = [{ id: 'saved', groupId: 'direct-task', role: 'agent', agentKind: 'codex', content: 'Saved report', createdAt: '2026-07-29T08:00:00Z' }]
    fixture.emitWorkspaceChanged()
    await flushPromises()
    const before = parse.mock.calls.filter(([content]) => content === 'Saved report').length
    expect(before).toBeGreaterThan(0)
    fixture.state.runningGroupIds = ['direct-task']
    fixture.state.runs = [{ runId: 'live', groupId: 'direct-task', targetKinds: ['codex'], agentRuns: [{ agentRunId: 'live-agent', kind: 'codex', round: 1, status: 'running', output: 'Live report', events: [] }] }]
    fixture.emitWorkspaceChanged()
    await flushPromises()
    expect(parse.mock.calls.filter(([content]) => content === 'Saved report')).toHaveLength(before)
    fixture.wrapper.unmount()
  })

  it('allows a task brief without extra text and consumes the binding after a successful send', async () => {
    const { wrapper, bridge } = await setup()
    expect(wrapper.get('.send-button').element.disabled).toBe(false)
    await wrapper.get('.send-button').trigger('click')
    await flushPromises()
    expect(bridge.localWorkspace.send).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'direct-task', deliveryTaskId: 'task-1', text: '' }))
    await wrapper.get('.composer-box textarea').setValue('Ordinary follow-up')
    await wrapper.get('.send-button').trigger('click')
    await flushPromises()
    expect(bridge.localWorkspace.send.mock.calls[1][0]).not.toHaveProperty('deliveryTaskId')
    wrapper.unmount()
  })

  it('retains the task binding when submission fails so retry sends the same task', async () => {
    const { wrapper, bridge } = await setup()
    bridge.localWorkspace.send.mockRejectedValueOnce(new Error('Send failed'))
    await wrapper.get('.send-button').trigger('click')
    await flushPromises()
    await wrapper.get('.send-button').trigger('click')
    await flushPromises()
    expect(bridge.localWorkspace.send.mock.calls.map(call => call[0].deliveryTaskId)).toEqual(['task-1', 'task-1'])
    wrapper.unmount()
  })
})
