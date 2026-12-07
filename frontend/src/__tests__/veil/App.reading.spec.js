import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationWorklog from '../../components/ConversationWorklog.vue'
import { useConversationTimelineLabels } from '../../composables/useConversationTimelineLabels.js'
import { setLocale, t } from '../../i18n.js'
import { mountApp } from './app-test-harness.js'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-onboarding-seen-v1', '1')
  setLocale('en')
})
afterEach(() => { delete window.veilDesktop; document.body.innerHTML = '' })

const events = Array.from({ length: 80 }, (_, index) => ({
  seq: index + 1, type: 'tool_result_summary', status: 'completed',
  title: `Command ${index + 1}`, summary: `Result ${index + 1}`, detail: `Output ${index + 1}`,
}))
const labels = useConversationTimelineLabels({ t })

describe('conversation reading', () => {
  it('keeps direct round-zero retry attempts in one response and removes empty failed conclusions', async () => {
    const { wrapper, state, emitWorkspaceChanged } = await mountApp(({ state }) => {
      state.groups.push({ id: 'quota-direct', name: 'Quota test', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false })
      state.messages.push({ id: 'quota-user', groupId: 'quota-direct', role: 'user', content: 'Package project' })
      state.runningGroupIds = ['quota-direct']
      state.runs = [{ runId: 'quota-run', groupId: 'quota-direct', mode: 'manual', currentRound: 0, targetKinds: ['codex'],
        agentRuns: [1, 2, 3].map(n => ({ agentRunId: `quota-${n}`, kind: 'codex', round: 0, status: n === 3 ? 'running' : 'failed',
          output: '', startedAt: 1000 * n, events: [{ id: 'agent', seq: 1, type: 'status', status: n === 3 ? 'running' : 'failed', title: 'agent' }] })) }]
    })
    await wrapper.get('.direct-session-open').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.message-row.agent')).toHaveLength(1)
    expect(wrapper.find('.trace-empty-output').exists()).toBe(false)
    expect(wrapper.get('.conversation-activity').text()).toBe('Thinking…')
    state.runs = []; state.runningGroupIds = []
    state.messages.push({ id: 'quota-failure', groupId: 'quota-direct', role: 'system', agentKind: 'codex',
      content: 'Codex failed: LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED',
      system: { key: 'system.agentCallFailed', params: { agent: 'Codex', reason: 'LOCAL_CODEX_ACCOUNT_QUOTA_EXHAUSTED' } },
      trace: { runId: 'quota-run', agentRunId: 'quota-3', round: 0, status: 'failed', events: [] } })
    emitWorkspaceChanged()
    await flushPromises()
    expect(wrapper.findAll('.message-row.system')).toHaveLength(1)
    expect(wrapper.text()).toContain('account usage limit has been reached')
    expect(wrapper.find('.trace-empty-output').exists()).toBe(false)
    wrapper.unmount()
  })

  it('loads relay history and the pending draft while preserving read-only mode until the user sends', async () => {
    const { wrapper, bridge } = await mountApp(({ state, bridge }) => {
      const group = { id: 'native-source', name: 'Original', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false }
      state.groups.push(group)
      bridge.codexDesktop = {
        refresh: vi.fn(async id => id === 'native-source' ? { linked: true, quotaExhausted: true, running: false } : { linked: false, relayContinuation: true, running: false }),
        continueWithRelay: vi.fn(async () => {
          state.groups.push({ ...group, id: 'relay-new' })
          state.messages.push({ id: 'copied-reply', groupId: 'relay-new', role: 'agent', agentKind: 'codex', content: 'The existing project is in the workspace.' })
          return { groupId: 'relay-new', text: 'Package the existing project', attachments: [] }
        }),
      }
    })
    await wrapper.get('.direct-session-open').trigger('click')
    await flushPromises()
    await wrapper.get('.session-continue-relay').trigger('click')
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('Package the existing project')
    expect(wrapper.text()).toContain('existing project is in the workspace')
    expect(wrapper.get('.composer-permission-hint').text()).toContain('Read-only')
    expect(wrapper.text()).toContain('Relay continuation')
    expect(bridge.localWorkspace.send).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('shows the persisted duration on an interrupted system reply', async () => {
    const { wrapper } = await mountApp(({ state }) => {
      state.groups.push({ id: 'interrupted-time', name: 'Codex', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false })
      state.messages.push({ id: 'time-user', groupId: 'interrupted-time', role: 'user', content: 'Continue' },
        { id: 'time-stop', groupId: 'interrupted-time', role: 'system', agentKind: 'codex', content: 'Interrupted',
          system: { key: 'system.agentInterrupted', params: { agent: 'Codex' } },
          trace: { runId: 'time-run', agentRunId: 'time-attempt', status: 'interrupted', startedAt: 1000, finishedAt: 86000, events: [] } })
    })
    await wrapper.get('.direct-session-open').trigger('click')
    await flushPromises()
    expect(wrapper.get('#message-time-stop .response-processing-time').text()).toBe('Interrupted · 1m 25s')
    expect(wrapper.find('#message-time-stop .is-active').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps reconnect notices in the activity headline and returns to the current tool after recovery', async () => {
    const retry = { type: 'warning', status: 'waiting', summary: 'Reconnecting... 2/5 (request timed out)' }
    const wrapper = mount(ConversationWorklog, { props: { status: 'running', events: [retry],
      typeLabel: labels.traceEventTypeLabel, eventTitle: labels.traceEventTitle, statusLabel: labels.runStatusLabel,
    } })
    expect(wrapper.get('.worklog-headline').text()).toContain('Reconnecting... 2/5')
    await wrapper.setProps({ events: [retry,
      { id: 'read', type: 'tool_result_summary', title: 'Read', summary: 'app.js', status: 'completed' },
      { id: 'build', type: 'tool_update', title: 'Bash', summary: 'npm test', status: 'streaming' }] })
    expect(wrapper.get('.worklog-headline').text()).toBe('Running npm test')
    wrapper.unmount()
  })

  it('updates one activity headline and preserves open details across tool lifecycle events', async () => {
    const start = { id: 'read', seq: 1, type: 'tool_start', title: 'Read', summary: 'src/app.js', status: 'running' }
    const wrapper = mount(ConversationWorklog, { props: { status: 'running', events: [start],
      typeLabel: labels.traceEventTypeLabel, eventTitle: labels.traceEventTitle, statusLabel: labels.runStatusLabel,
    } })
    expect(wrapper.findAll('.execution-details > summary')).toHaveLength(1)
    expect(wrapper.get('.worklog-headline').text()).toBe('Reading src/app.js')
    expect(wrapper.find('.worklog-open-details').exists()).toBe(false)
    const details = wrapper.get('.execution-details')
    details.element.open = true
    await details.trigger('toggle')
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    await wrapper.setProps({ open: true })
    const readResult = { ...start, seq: 2, type: 'tool_result_summary', status: 'completed', detail: 'File contents' }
    const command = { id: 'build', seq: 3, type: 'tool_start', title: 'Bash', summary: 'npm run build', status: 'running' }
    await wrapper.setProps({ events: [start, readResult, command] })
    expect(details.element.open).toBe(true)
    expect(wrapper.get('.worklog-headline').text()).toBe('Running npm run build')
    expect(wrapper.findAll('.trace-inline-event')).toHaveLength(2)
    const output = wrapper.get('.trace-inline-event details')
    output.element.open = true
    await output.trigger('toggle')
    expect(wrapper.text()).toContain('File contents')
    await wrapper.setProps({ status: 'completed', events: [start, readResult, command,
      { ...command, seq: 4, type: 'tool_result_summary', status: 'completed' }] })
    expect(details.element.open).toBe(true)
    expect(output.element.open).toBe(true)
    expect(wrapper.get('.worklog-headline').text()).toBe('Read files (1), Ran commands (1)')
    setLocale('zh')
    await flushPromises()
    expect(wrapper.get('.worklog-headline').text()).toBe('已读取文件 1 次、执行命令 1 次')
    wrapper.unmount()
  })

  it('counts a retained start and result as one completed operation', () => {
    const wrapper = mount(ConversationWorklog, { props: { status: 'completed', events: [
      { type: 'tool_start', title: 'Bash', summary: 'npm run build', status: 'completed' },
      { type: 'tool_result_summary', title: 'Bash', summary: 'npm run build', status: 'completed' },
    ], typeLabel: labels.traceEventTypeLabel, eventTitle: labels.traceEventTitle, statusLabel: labels.runStatusLabel } })
    expect(wrapper.get('summary').text()).toContain('Ran commands (1)')
    wrapper.unmount()
  })

  it('renders a completed greeting without generic warnings or duplicate process rows', async () => {
    const { wrapper } = await mountApp(({ state }) => {
      state.groups.push({ id: 'greeting', name: 'Codex', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false })
      state.messages.push({ id: 'hello-user', role: 'user', groupId: 'greeting', content: 'hi' },
        { id: 'hello-agent', role: 'agent', agentKind: 'codex', groupId: 'greeting', content: 'Hi! What would you like help with?',
          trace: { runId: 'hello-run', agentRunId: 'hello-attempt', status: 'completed', events: [
            { type: 'warning', title: 'Warning', status: 'waiting' },
            { type: 'tool_result_summary', title: 'tool', status: 'completed' },
          ] } })
    })
    await wrapper.get('.direct-session-open').trigger('click')
    await flushPromises()
    const reply = wrapper.get('#message-hello-agent')
    expect(reply.text()).toContain('Hi! What would you like help with?')
    expect(reply.find('.conversation-workstream').exists()).toBe(false)
    expect(reply.find('.message-worklog').exists()).toBe(false)
    expect(reply.find('.message-avatar-wrap').exists()).toBe(false)
    expect(reply.find('.message-meta > strong').exists()).toBe(false)
    expect(wrapper.find('.user-message-meta > strong').exists()).toBe(false)
    expect(wrapper.find('.active-topic-label').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows the thinking label while waiting without tool activity', async () => {
    const { wrapper } = await mountApp(({ state }) => {
      state.groups.push({ id: 'waiting', name: 'Codex', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'], workdir: '', allowWrite: false })
      state.messages.push({ id: 'waiting-user', groupId: 'waiting', role: 'user', content: 'hi' },
        { id: 'waiting-agent', groupId: 'waiting', role: 'agent', agentKind: 'codex', content: '',
          trace: { runId: 'waiting-run', agentRunId: 'waiting-attempt', status: 'running', events: [] } })
    })
    await wrapper.get('.direct-session-open').trigger('click')
    await flushPromises()
    const reply = wrapper.get('#message-waiting-agent')
    expect(reply.get('.conversation-activity').attributes('aria-label')).toBe('Thinking…')
    expect(reply.find('.typing-bars').exists()).toBe(false)
    expect(reply.get('.conversation-activity').text()).toBe('Thinking…')
    setLocale('zh')
    await flushPromises()
    expect(reply.get('.conversation-activity').text()).toBe('正在思考…')
    expect(reply.text()).not.toContain('Execution history')
    expect(reply.find('.message-worklog').exists()).toBe(false)
    expect(reply.find('.message-trace-button').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps all work collapsed and mounts steps and command output only when requested', async () => {
    const wrapper = mount(ConversationWorklog, { props: {
      events, status: 'completed', typeLabel: labels.traceEventTypeLabel,
      eventTitle: labels.traceEventTitle, statusLabel: labels.runStatusLabel,
    } })
    expect(wrapper.findAll('.worklog-event')).toHaveLength(0)
    expect(wrapper.text()).toContain('Ran commands (80)')
    expect(wrapper.text()).not.toContain('Command 78')
    expect(wrapper.find('.trace-inline-event-body').exists()).toBe(false)
    await wrapper.setProps({ open: true })
    expect(wrapper.findAll('.worklog-event')).toHaveLength(80)
    const entry = wrapper.findAll('.worklog-event details')[77]
    entry.element.open = true
    await entry.trigger('toggle')
    expect(entry.text()).toContain('Output 78')
    await wrapper.setProps({ events: events.map(event => ({ ...event, detail: `${event.detail}\nUpdated` })) })
    expect(entry.element.open).toBe(true)
    expect(wrapper.get('.trace-inline-event-body').text()).toContain('Output 78')
    await wrapper.setProps({ open: false })
    expect(wrapper.findAll('.trace-inline-event')).toHaveLength(0)
    expect(wrapper.find('.trace-inline-event-body').exists()).toBe(false)
    setLocale('zh')
    await flushPromises()
    expect(wrapper.get('.execution-details > summary').text()).toContain('执行命令 80 次')
    wrapper.unmount()
  })

  it('summarizes issues and shows one current action only while the run is live', async () => {
    const wrapper = mount(ConversationWorklog, { props: {
      events: [{ seq: 1, type: 'tool_result_summary', status: 'failed', title: 'Bash' },
        { seq: 2, type: 'warning', status: 'waiting', title: 'Waiting for output' },
        { seq: 3, type: 'tool_start', status: 'running', title: 'Read report' }],
      status: 'running', typeLabel: labels.traceEventTypeLabel, eventTitle: labels.traceEventTitle, statusLabel: labels.runStatusLabel,
    } })
    expect(wrapper.text()).not.toContain('1 failed')
    expect(wrapper.text()).not.toContain('1 alerts')
    expect(wrapper.get('.worklog-headline').text()).toContain('Read report')
    expect(wrapper.findAll('.worklog-event')).toHaveLength(0)
    await wrapper.setProps({ status: 'completed' })
    expect(wrapper.get('.worklog-headline').text()).not.toContain('Read report')
    expect(wrapper.text()).not.toContain('Waiting for output')
    wrapper.unmount()
  })

  it('places inline progress before the answer and keeps tool details folded and inspectable', async () => {
    const { wrapper } = await mountApp(({ state }) => {
      state.groups.push({ id: 'reading', name: 'Reading', agentKinds: ['codex'], workdir: '', allowWrite: false })
      state.messages.push(
        { id: 'question', groupId: 'reading', role: 'user', content: 'Review the project', createdAt: '2026-11-08T08:00:00Z' },
        { id: 'answer', groupId: 'reading', role: 'agent', agentKind: 'codex', threadRootId: 'question', content: '## Ready\n\nThe review is complete.', createdAt: '2026-11-08T08:01:00Z',
          trace: { runId: 'run-reading', agentRunId: 'attempt-reading', status: 'completed', events: events.slice(-4) } },
      )
    })
    await wrapper.get('.conversation-link').trigger('click')
    await flushPromises()
    const row = wrapper.get('#message-answer')
    const body = row.get('.message-answer')
    expect(body.element.compareDocumentPosition(row.get('.response-process-flow').element) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(row.find('.response-process-details').exists()).toBe(false)
    expect(row.get('.execution-details').element.open).toBe(false)
    expect(body.attributes('role')).toBeUndefined()
    expect(body.attributes('tabindex')).toBeUndefined()
    await body.trigger('click')
    expect(wrapper.find('.run-trace-panel').exists()).toBe(false)
    const disclosure = row.get('.execution-details')
    disclosure.element.open = true
    await disclosure.trigger('toggle')
    await row.get('.worklog-open-details').trigger('click')
    await flushPromises()
    expect(wrapper.find('.run-trace-panel').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.run-trace-panel').exists()).toBe(false)
    wrapper.unmount()
  })
})
