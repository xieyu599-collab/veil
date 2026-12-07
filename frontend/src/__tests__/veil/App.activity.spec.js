import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deferred, mountApp } from './app-test-harness.js'
import { setLocale } from '../../i18n.js'

const group = id => ({ id, name: id, conversationType: 'group', agentKinds: ['codex'], workdir: '', allowWrite: false })
const attempt = (events = [], output = '') => ({ agentRunId: 'attempt', kind: 'codex', round: 1, turnSeq: 1,
  status: 'running', startedAt: Date.now(), events, output })
const run = (agentRuns = []) => ({ runId: 'run', groupId: 'first', threadRootId: 'question', mode: 'manual',
  targetKinds: ['codex'], currentRound: 1, agentRuns })
const command = { id: 'tool', seq: 1, type: 'tool_start', title: 'command', summary: 'node inspect-project.cjs --verbose', status: 'running' }

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-onboarding-seen-v1', '1')
  localStorage.setItem('veil-group-reading-mode', 'timeline')
  setLocale('en')
})
afterEach(() => { delete window.veilDesktop; document.body.innerHTML = '' })

describe('reply activity in the conversation', () => {
  it('shows immediate preparation only in the sending conversation and hands off without a blank state', async () => {
    const sending = deferred()
    const { wrapper, state, emitWorkspaceChanged, emitOpenGroup } = await mountApp(({ state, bridge }) => {
      state.groups.push(group('first'), group('second'))
      bridge.localWorkspace.send.mockImplementation(() => sending.promise)
    })
    emitOpenGroup({ groupId: 'first' }); await flushPromises()
    await wrapper.get('.composer-box textarea').setValue('Review the project')
    await wrapper.get('.send-button').trigger('click')
    expect(wrapper.get('.conversation-activity').attributes('data-phase')).toBe('preparing')
    expect(wrapper.find('.conversation-empty').exists()).toBe(false)
    emitOpenGroup({ groupId: 'second' }); await flushPromises()
    expect(wrapper.find('.conversation-activity').exists()).toBe(false)
    emitOpenGroup({ groupId: 'first' }); await flushPromises()
    expect(wrapper.get('.conversation-activity').text()).toBe('Preparing…')

    state.messages.push({ id: 'question', groupId: 'first', role: 'user', content: 'Review the project' })
    state.runningGroupIds = ['first']; state.runs = [run()]
    emitWorkspaceChanged(); await flushPromises()
    expect(wrapper.findAll('.conversation-activity')).toHaveLength(1)
    expect(wrapper.get('.conversation-activity').text()).toBe('Preparing…')
    state.runs[0].agentRuns = [attempt()]
    emitWorkspaceChanged(); await flushPromises()
    expect(wrapper.findAll('.conversation-activity')).toHaveLength(1)
    expect(wrapper.get('.conversation-activity').text()).toBe('Thinking…')
    sending.resolve(state); await flushPromises()
    expect(wrapper.get('.conversation-activity').text()).toBe('Thinking…')
    wrapper.unmount()
  })

  it('clears preparation when sending fails and keeps the draft available', async () => {
    const sending = deferred()
    const { wrapper, emitOpenGroup } = await mountApp(({ state, bridge }) => {
      state.groups.push(group('first'))
      bridge.localWorkspace.send.mockImplementation(() => sending.promise)
    })
    emitOpenGroup({ groupId: 'first' }); await flushPromises()
    await wrapper.get('.composer-box textarea').setValue('Keep my question')
    await wrapper.get('.send-button').trigger('click')
    expect(wrapper.get('.conversation-activity').text()).toBe('Preparing…')
    sending.reject(new Error('LOCAL_WORKSPACE_UNAVAILABLE')); await flushPromises()
    expect(wrapper.find('.conversation-activity').exists()).toBe(false)
    expect(wrapper.get('.composer-box textarea').element.value).toBe('Keep my question')
    wrapper.unmount()
  })

  it('keeps tool commands folded, restores thinking after a result, and places feedback after the answer', async () => {
    const { wrapper, state, emitWorkspaceChanged, emitOpenGroup } = await mountApp(({ state }) => {
      state.groups.push(group('first')); state.runningGroupIds = ['first']
      state.messages.push({ id: 'question', groupId: 'first', role: 'user', content: 'Review the project' })
      state.runs = [run([attempt([command])])]
    })
    emitOpenGroup({ groupId: 'first' }); await flushPromises()
    const row = wrapper.get('.message-row.agent')
    expect(row.get('.conversation-activity').text()).toBe('Running a command')
    expect(row.get('.worklog-headline').text()).toBe('Run commands · 1')
    expect(row.get('.execution-details').element.open).toBe(false)
    expect(row.text()).not.toContain('inspect-project')
    const toolDetails = row.get('.execution-details')
    toolDetails.element.open = true; await toolDetails.trigger('toggle')
    expect(row.text()).toContain('inspect-project')
    state.runs[0].agentRuns[0].events.push({ ...command, seq: 2, type: 'tool_result_summary', status: 'completed' })
    emitWorkspaceChanged(); await flushPromises()
    expect(row.get('.conversation-activity').text()).toBe('Thinking…')
    expect(row.get('.worklog-headline').text()).toBe('Run commands · 1')
    expect(toolDetails.element.open).toBe(true)
    state.runs[0].agentRuns[0].output = 'The review is ready.'
    emitWorkspaceChanged(); await flushPromises()
    expect(row.get('.conversation-activity').text()).toBe('Replying')
    expect(row.get('.message-answer').element.compareDocumentPosition(row.get('.conversation-activity').element)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    state.runs[0].agentRuns[0].status = 'completed'
    emitWorkspaceChanged(); await flushPromises()
    expect(wrapper.find('.conversation-activity').exists()).toBe(false)
    wrapper.unmount()
  })

  it('reacts to confirmation gates while the message itself remains unchanged', async () => {
    const { wrapper, state, emitWorkspaceChanged, emitOpenGroup } = await mountApp(({ state }) => {
      state.groups.push(group('first')); state.runningGroupIds = ['first']
      state.messages.push({ id: 'question', groupId: 'first', role: 'user', content: 'Review the project' })
      state.runs = [run([attempt()])]
    })
    emitOpenGroup({ groupId: 'first' }); await flushPromises()
    expect(wrapper.get('.conversation-activity').text()).toBe('Thinking…')
    const gateId = `human-gate-${'a'.repeat(64)}`
    state.runs[0].waitingGateIds = [gateId]
    state.humanGates = [{ gateId, type: 'decision', runId: 'run', agentRunId: 'attempt', agentKind: 'codex',
      status: 'pending', createdAt: '2026-11-13T08:00:00Z', summary: 'Permission required',
      options: [{ optionId: 'accept', name: 'Accept', kind: 'accept' }] }]
    emitWorkspaceChanged(); await flushPromises()
    expect(wrapper.get('.conversation-activity').text()).toBe('Waiting for your confirmation')
    expect(wrapper.get('.conversation-activity').attributes('data-busy')).toBe('false')
    state.humanGates = []; emitWorkspaceChanged(); await flushPromises()
    expect(wrapper.get('.conversation-activity').text()).toBe('Thinking…')
    wrapper.unmount()
  })
})
