import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { continuousConversationLanes, parallelConversationTopics, replyModelLabel } from '../../parallelConversationModel.js'
import ConversationReplyLane from '../../components/ConversationReplyLane.vue'
import ConversationParallelView from '../../components/ConversationParallelView.vue'
import { setLocale, t } from '../../i18n.js'
import { mountApp } from './app-test-harness.js'

const kinds = ['codex', 'claude', 'hermes', 'deepseek-harness']
const question = id => ({ id, role: 'user', groupId: 'parallel', content: `Question ${id}` })
const reply = (id, root, kind, round = 1, runId = 'run-a') => ({
  id, groupId: 'parallel', role: 'agent', agentKind: kind, threadRootId: root, content: `Answer ${id}`,
  createdAt: `2026-11-09T10:0${round}:00Z`,
  trace: { runId, round, agentRunId: `attempt-${id}`, status: 'completed', events: [] },
})

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('veil-onboarding-seen-v1', '1')
  setLocale('en')
})
afterEach(() => { delete window.veilDesktop; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('parallel conversation projection', () => {
  it('keeps full targeted history, all rounds, failures and folded notices', () => {
    const failed = { ...reply('failed', 'first', 'claude'), role: 'system' }
    const messages = [{ id: 'orphan', role: 'system' }, { ...question('first'), targetKinds: ['codex', 'claude'] },
      reply('one', 'first', 'codex'), failed, reply('two', 'first', 'codex', 2),
      { id: 'notice', role: 'system', threadRootId: 'first' },
      { ...question('second'), targetKinds: ['hermes'] }, reply('three', 'second', 'hermes')]
    const result = continuousConversationLanes(messages, { agentKinds: kinds })
    expect(result.kinds).toEqual(['codex', 'claude', 'hermes'])
    expect(result.lanes.get('codex').messages.map(message => message.id)).toEqual(['first', 'one', 'two'])
    expect(result.lanes.get('claude').messages.map(message => message.id)).toEqual(['first', 'failed'])
    expect(result.lanes.get('hermes').messages.map(message => message.id)).toEqual(['second', 'three'])
    expect(result.notices.map(message => message.id)).toEqual(['orphan', 'notice'])
    expect(result.lanes.get('claude').messages[1]).toBe(failed)
  })

  it('waits for the current round while preserving historical models and completed replies', () => {
    const result = continuousConversationLanes([
      { ...question('q'), targetKinds: ['codex', 'claude'] }, reply('old', 'q', 'codex'),
    ], { agentKinds: kinds }, { runId: 'run-a', threadRootId: 'q', currentRound: 2, targetKinds: ['codex', 'hermes'],
      agentRuns: [{ kind: 'codex', round: 1, status: 'completed' }] })
    expect(result.kinds).toEqual(['codex', 'claude', 'hermes'])
    expect(result.lanes.get('codex')).toMatchObject({ waiting: true, agent: null, currentMessage: null })
    expect(result.lanes.get('codex').messages.map(message => message.id)).toEqual(['q', 'old'])
    expect(result.lanes.get('claude').waiting).toBe(false)
    expect(result.lanes.get('hermes').waiting).toBe(true)
  })

  it('keeps questions, runs, rounds, failures and unrouted notices distinct', () => {
    const messages = [
      { id: 'orphan', role: 'system', content: 'Unrouted warning' },
      question('first'), reply('a', 'first', 'codex', 2), reply('b', 'first', 'claude', 1),
      { ...reply('failure', 'first', 'hermes', 2), role: 'system', content: 'Failed' },
      reply('retry-run', 'first', 'codex', 1, 'run-b'),
      question('second'), reply('c', 'second', 'codex', 1, 'run-c'),
    ]
    const { topics, unassigned } = parallelConversationTopics(messages, { agentKinds: kinds })
    expect(topics.map(topic => topic.id)).toEqual(['first', 'second'])
    expect(topics[0].rounds.map(round => [round.runId, round.number])).toEqual([['run-a', 1], ['run-a', 2], ['run-b', 1]])
    expect(topics[0].rounds[1].messages.map(message => message.id)).toEqual(['a', 'failure'])
    expect(unassigned.map(message => message.id)).toEqual(['orphan'])
    expect(topics[1].rounds[0].messages.map(message => message.id)).toEqual(['c'])
  })

  it('hides ignored routing hints but keeps actionable task notices', () => {
    const { notices } = continuousConversationLanes([
      question('q'),
      { id: 'ignored-route', role: 'system', threadRootId: 'q', system: { key: 'system.autoRouteIgnored' } },
      { id: 'blocked', role: 'system', threadRootId: 'q', system: { key: 'system.autoTaskBlocked' } },
    ], { agentKinds: kinds })

    expect(notices.map(message => message.id)).toEqual(['blocked'])
  })

  it('shows pending participants before the first token without inventing model identities', () => {
    const run = { runId: 'run-live', threadRootId: 'q', targetKinds: ['codex', 'claude'], agentRuns: [
      { kind: 'codex', round: 1, status: 'running' },
    ] }
    const { topics } = parallelConversationTopics([question('q')], { agentKinds: kinds }, run)
    expect(topics[0].rounds[0].kinds).toEqual(['codex', 'claude'])
    expect(topics[0].rounds[0].agents[0].status).toBe('running')
    expect(replyModelLabel({ agentKind: 'codex', model: 'current-preference' })).toBe('')
    expect(replyModelLabel({ trace: { modelId: 'recorded-model' } })).toBe('recorded-model')
  })

  it('creates the pending next round before dispatching its first Agent', () => {
    const { topics } = parallelConversationTopics([question('q'), reply('a', 'q', 'codex')], { agentKinds: kinds }, {
      runId: 'run-a', threadRootId: 'q', currentRound: 2, targetKinds: kinds,
      agentRuns: [{ kind: 'codex', round: 1, status: 'completed' }],
    })
    expect(topics[0].rounds.map(round => round.number)).toEqual([1, 2])
    expect(topics[0].rounds[1].kinds).toEqual(kinds)
    expect(topics[0].rounds[1].messages).toEqual([])
  })
})

describe('parallel conversation reading', () => {
  it('reveals complete model turns in timeline while both agents continue streaming in parallel view', async () => {
    localStorage.setItem('veil-group-reading-mode', 'timeline')
    const { wrapper, state, emitWorkspaceChanged } = await mountApp(({ state }) => {
      state.groups.push({ id: 'parallel', name: 'Concurrent reading', agentKinds: ['codex', 'claude'], allowWrite: false, workdir: '' })
      state.messages.push(question('live'))
      state.runningGroupIds = ['parallel']
      state.runs = [{ runId: 'run-live', groupId: 'parallel', threadRootId: 'live', mode: 'manual', targetKinds: ['codex', 'claude'],
        agentRuns: ['codex', 'claude'].map((kind, index) => ({ kind, agentRunId: `attempt-${kind}`, turnSeq: index + 1,
          status: 'running', output: `${kind} is replying.`, startedAt: 1000 + index,
          events: [{ id: 'user-assignment', seq: 1, type: 'status', title: 'user_assignment', summary: 'Review this project' },
            { id: 'progress', seq: 2, type: 'commentary', summary: `${kind} has inspected the files.\nChecking the next part.` },
            { id: 'tool', seq: 3, type: 'tool_start', title: 'command', summary: 'npm test', status: 'running' }] })) }]
    })
    try {
      await wrapper.get('.conversation-link').trigger('click')
      await flushPromises()
      expect(wrapper.findAll('.message-row.agent')).toHaveLength(1)
      expect(wrapper.get('.workstream-narrative-content').text()).toContain('codex has inspected')
      expect(wrapper.find('.message-assigned-task').exists()).toBe(false)
      expect(wrapper.find('.response-process-details').exists()).toBe(false)
      expect(wrapper.find('.progress-participants').exists()).toBe(false)
      expect(wrapper.get('.run-status-disclosure').element.open).toBe(false)
      expect(wrapper.get('.execution-details').element.open).toBe(false)
      await wrapper.get('.conversation-reading-modes button:nth-child(2)').trigger('click')
      expect(wrapper.findAll('.reply-lane')).toHaveLength(2)
      expect(wrapper.get('.reply-lane[data-kind="claude"]').text()).toContain('claude is replying.')
      await wrapper.get('.conversation-reading-modes button:nth-child(3)').trigger('click')
      expect(wrapper.findAll('.message-row.agent')).toHaveLength(1)
      // The later model can finish first: it stays retained and is not exposed early.
      state.runs[0].agentRuns[1].status = 'completed'
      state.runs[0].agentRuns[1].output = 'Claude finished first.'
      emitWorkspaceChanged()
      await flushPromises()
      expect(wrapper.findAll('.message-row.agent')).toHaveLength(1)
      state.runs[0].agentRuns[0].status = 'failed'
      emitWorkspaceChanged()
      await flushPromises()
      expect(wrapper.findAll('.message-row.agent').map(row => row.attributes('data-agent-kind'))).toEqual(['codex', 'claude'])
      expect(wrapper.text()).toContain('Claude finished first.')
    } finally { wrapper.unmount() }
  })
  async function setup(comparison = true) {
    if (comparison) localStorage.setItem('veil-group-reading-mode', 'parallel')
    const app = await mountApp(({ state }) => {
      state.groups.push({ id: 'parallel', name: 'Parallel review', agentKinds: kinds, workdir: '', allowWrite: false })
      state.messages.push(question('first'), ...kinds.map(kind => reply(`first-${kind}`, 'first', kind)),
        question('second'), ...kinds.map(kind => reply(`second-${kind}`, 'second', kind)))
    })
    await app.wrapper.get('.conversation-link').trigger('click')
    await flushPromises()
    return app
  }

  it('shows continuous history in every model lane and retains the shared composer', async () => {
    const { wrapper } = await setup()
    expect(wrapper.findAll('.reply-lane')).toHaveLength(4)
    expect(wrapper.find('#message-first-codex').exists()).toBe(true)
    expect(wrapper.get('#message-second-codex').text()).toContain('Answer second-codex')
    expect(wrapper.findAll('textarea')).toHaveLength(1)
    expect(wrapper.find('.parallel-agent-picker').exists()).toBe(false)
    expect(wrapper.find('.parallel-question-picker').exists()).toBe(false)
    expect(wrapper.find('.parallel-round-navigation').exists()).toBe(false)
    for (const lane of wrapper.findAll('.reply-lane')) {
      expect(lane.findAll('[data-message-id]').map(row => row.attributes('data-message-id'))).toEqual([
        'first', `first-${lane.attributes('data-kind')}`, 'second', `second-${lane.attributes('data-kind')}`,
      ])
    }
    const ids = wrapper.findAll('[data-message-id]').map(row => row.attributes('id'))
    expect(new Set(ids).size).toBe(ids.length)
    await wrapper.get('.conversation-reading-modes button:nth-child(3)').trigger('click')
    expect(wrapper.findAll('.reply-lane')).toHaveLength(0)
    expect(wrapper.find('#message-first-codex').exists()).toBe(true)
    expect(wrapper.find('#message-second-codex').exists()).toBe(true)
    expect(localStorage.getItem('veil-group-reading-mode')).toBe('timeline')
    wrapper.unmount()
  })

  it('shows Agent reply times and persists a reordered model sequence per conversation', async () => {
    const { wrapper } = await setup()
    const times = wrapper.findAll('.reply-lane .message-row.agent .message-footer-actions > time')
    expect(times).toHaveLength(8)
    expect(times[0].text()).not.toBe('')

    await wrapper.get('.reply-lane[data-kind="deepseek-harness"] .reply-lane-order button[aria-label="Move DeepSeek Harness earlier"]').trigger('click')
    const sequence = () => wrapper.findAll('.parallel-replies > .reply-lane').map(lane => lane.attributes('data-kind'))
    expect(sequence()).toEqual(['codex', 'claude', 'deepseek-harness', 'hermes'])
    expect(JSON.parse(localStorage.getItem('veil-group-agent-order:parallel')))
      .toEqual(['codex', 'claude', 'deepseek-harness', 'hermes'])
    wrapper.unmount()

    const reopened = await setup()
    expect(reopened.wrapper.findAll('.parallel-replies > .reply-lane').map(lane => lane.attributes('data-kind')))
      .toEqual(['codex', 'claude', 'deepseek-harness', 'hermes'])
    reopened.wrapper.unmount()
  })

  it('locates a historical source without hiding the rest of the conversation', async () => {
    const { wrapper } = await setup()
    const view = wrapper.findComponent(ConversationParallelView)
    view.props('controller').traceSourceRequest.value = { messageId: 'first-hermes', rootId: 'first' }
    await nextTick()
    await nextTick()
    expect(wrapper.find('#message-first-hermes').exists()).toBe(true)
    expect(wrapper.find('#message-second-hermes').exists()).toBe(true)
    expect(wrapper.get('#message-first-hermes').attributes('tabindex')).toBe('-1')
    expect(wrapper.find('.reply-lane-latest').exists()).toBe(false)
    wrapper.unmount()
  })

  it('omits navigation and duplicate Agent choices for a single question and round', async () => {
    localStorage.setItem('veil-group-reading-mode', 'parallel')
    const { wrapper } = await mountApp(({ state }) => {
      state.groups.push({ id: 'parallel', name: 'Single question', agentKinds: kinds, workdir: '', allowWrite: false })
      state.messages.push(question('only'), ...kinds.map(kind => reply(`only-${kind}`, 'only', kind)))
    })
    await wrapper.get('.conversation-link').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.reply-lane')).toHaveLength(4)
    expect(wrapper.find('.parallel-navigation').exists()).toBe(false)
    expect(wrapper.find('.parallel-agent-picker').exists()).toBe(false)
    expect(wrapper.find('select').exists()).toBe(false)
    wrapper.unmount()
  })

  it('opens the matching model for a historical source in individual mode', async () => {
    const { wrapper } = await setup(false)
    const view = wrapper.findComponent(ConversationParallelView)
    view.props('controller').traceSourceRequest.value = { messageId: 'first-hermes', rootId: 'first' }
    await nextTick()
    await nextTick()
    const lane = wrapper.get('.reply-lane[data-kind="hermes"]')
    expect(lane.isVisible()).toBe(true)
    expect(lane.get('#message-first-hermes').attributes('tabindex')).toBe('-1')
    expect(lane.find('#message-second-hermes').exists()).toBe(true)
    expect(wrapper.find('.parallel-question-picker').exists()).toBe(false)
    wrapper.unmount()
  })

  it('defaults to one full-width reply and returns to latest when switching models', async () => {
    const { wrapper } = await setup(false)
    expect(wrapper.findAll('.reply-lane')).toHaveLength(1)
    expect(wrapper.get('.reply-lane').attributes('data-kind')).toBe('codex')
    expect(wrapper.findAll('.parallel-agent-picker button')).toHaveLength(4)
    const scroller = wrapper.get('.reply-lane-scroll').element
    await wrapper.get('.reply-lane-scroll').trigger('pointerdown')
    scroller.scrollTop = 123
    await wrapper.get('.parallel-agent-picker button:nth-child(3)').trigger('click')
    expect(wrapper.get('.reply-lane[data-kind="hermes"]').isVisible()).toBe(true)
    expect(wrapper.get('.reply-lane[data-kind="codex"]').isVisible()).toBe(false)
    // Chromium may report/reset a scroller's offset while display:none.
    scroller.scrollTop = 0
    await wrapper.get('.reply-lane[data-kind="codex"] .reply-lane-scroll').trigger('scroll')
    await wrapper.get('.parallel-agent-picker button:nth-child(1)').trigger('click')
    expect(wrapper.get('.reply-lane[data-kind="codex"] .reply-lane-scroll').element).toBe(scroller)
    expect(scroller.scrollTop).toBe(scroller.scrollHeight)
    await wrapper.get('.conversation-reading-modes button:nth-child(2)').trigger('click')
    expect(wrapper.findAll('.reply-lane')).toHaveLength(4)
    expect(wrapper.get('.parallel-replies').attributes('data-count')).toBe('4')
    wrapper.unmount()
  })

  it('shows streamed text after the source check and before other participants finish', async () => {
    const { wrapper, emitRunEvent } = await mountApp(({ state }) => {
      state.groups.push({ id: 'parallel', name: 'Live replies', agentKinds: kinds, workdir: '', allowWrite: false })
      state.messages.push(question('live'))
      state.runningGroupIds = ['parallel']
      state.runs = [{ runId: 'run-live', groupId: 'parallel', threadRootId: 'live', targetKinds: kinds, mode: 'auto', currentRound: 1,
        orchestration: { version: 4, discussionStyle: 'sequential', phase: 'discussion' }, agentRuns: [] }]
    })
    await wrapper.get('.conversation-link').trigger('click')
    const event = { runId: 'run-live', agentRunId: 'attempt-live', groupId: 'parallel', threadRootId: 'live', agentKind: 'codex', round: 1 }
    emitRunEvent({ ...event, seq: 1, id: 'codex-source-account', type: 'status', title: 'codex_source_account', status: 'completed' })
    await flushPromises()
    expect(wrapper.get('.reply-lane-status').text()).not.toContain('Completed')
    emitRunEvent({ ...event, seq: 2, type: 'answer_delta', status: 'running', delta: 'A reply that is still streaming.' })
    emitRunEvent({ ...event, seq: 3, id: 'agent', type: 'status', status: 'running' })
    await flushPromises()
    expect(wrapper.get('.message-answer').text()).toContain('A reply that is still streaming.')
    expect(wrapper.find('.trace-inline-details').exists()).toBe(false)
    const body = wrapper.get('.reply-lane .message-row.agent .message-body').element
    expect(body.querySelector('.message-answer').compareDocumentPosition(body.querySelector('.message-footer-actions')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await wrapper.get('.parallel-agent-picker button:nth-child(2)').trigger('click')
    expect(wrapper.get('.reply-lane[data-kind="claude"] .reply-lane-empty').text()).toContain('Waiting for earlier replies')
    wrapper.unmount()
  })

  it('keeps the focused Agent visible when the available width becomes narrow', async () => {
    let resized
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback }
      observe(element) { if (element.classList.contains('parallel-conversation')) resized = this.callback }
      unobserve() {}
      disconnect() {}
    })
    const { wrapper } = await setup()
    await wrapper.get('.reply-lane[data-kind="hermes"] .reply-lane-header > .icon-button').trigger('click')
    resized([{ contentRect: { width: 650 } }])
    await nextTick()
    expect(wrapper.findAll('.reply-lane')).toHaveLength(1)
    expect(wrapper.get('.reply-lane').attributes('data-kind')).toBe('hermes')
    await wrapper.get('.parallel-conversation').trigger('keydown', { key: 'Escape' })
    const agents = wrapper.findAll('.parallel-agent-picker button[aria-pressed="true"]')
    expect(agents).toHaveLength(1)
    wrapper.unmount()
  })

  it('focuses a reply and restores the other mounted regions with Escape', async () => {
    const { wrapper } = await setup()
    const lane = wrapper.get('.reply-lane[data-kind="hermes"]')
    const scroller = lane.get('.reply-lane-scroll').element
    scroller.scrollTop = 123
    await lane.get('.reply-lane-header > .icon-button').trigger('click')
    expect(wrapper.get('.parallel-replies').attributes('data-count')).toBe('1')
    await wrapper.get('.parallel-conversation').trigger('keydown', { key: 'Escape' })
    expect(wrapper.get('.parallel-replies').attributes('data-count')).toBe('4')
    expect(wrapper.get('.reply-lane[data-kind="hermes"] .reply-lane-scroll').element).toBe(scroller)
    expect(scroller.scrollTop).toBe(123)
    setLocale('zh')
    await nextTick()
    expect(wrapper.get('.conversation-reading-modes').text()).toContain('并排阅读')
    wrapper.unmount()
  })

  it('pauses streamed following on upward wheel input and resumes only at the bottom', async () => {
    const frames = new Map()
    let frameId = 0
    vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { frames.set(++frameId, callback); return frameId }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn(id => frames.delete(id)))
    const message = reply('live', 'q', 'codex')
    const wrapper = mount(ConversationReplyLane, {
      props: { kind: 'codex', messages: [message], waiting: true, controller: {
        t, theme: ref('dark'), messageTraceKey: item => item.id,
        messageTraceStatus: () => 'running', runStatusLabel: status => status,
      } },
      global: { stubs: { ConversationMessageList: true } },
    })
    await flushPromises()
    const scroller = wrapper.get('.reply-lane-scroll').element
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 } })
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    await wrapper.setProps({ messages: [{ ...message, content: 'Pending output' }] })
    await wrapper.get('.reply-lane').trigger('wheel', { deltaY: -20 })
    expect(frames.size).toBe(0)
    scroller.scrollTop = 300
    await wrapper.get('.reply-lane-scroll').trigger('scroll')
    expect(frames.size).toBe(0)
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    expect(scroller.scrollTop).toBe(300)

    await wrapper.setProps({ messages: [{ ...message, content: 'More streamed text' }] })
    expect(frames.size).toBe(0)
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    expect(scroller.scrollTop).toBe(300)

    scroller.scrollTop = 1600
    await wrapper.get('.reply-lane-scroll').trigger('scroll')
    await wrapper.setProps({ messages: [{ ...message, content: 'Resumed output' }] })
    expect(frames.size).toBe(1)
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    expect(scroller.scrollTop).toBe(2000)
    expect(wrapper.find('.reply-lane-latest').exists()).toBe(false)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('labels the designated finalizer in both locales', async () => {
    const wrapper = mount(ConversationReplyLane, {
      props: { kind: 'codex', messages: [reply('finalizer', 'q', 'codex')], finalizer: true, controller: {
        t, theme: ref('dark'), messageTraceKey: item => item.id,
        messageTraceStatus: () => 'completed', runStatusLabel: status => status,
      } },
      global: { stubs: { ConversationMessageList: true } },
    })
    expect(wrapper.get('.reply-lane-finalizer').text()).toBe('Finalizer')
    setLocale('zh')
    await nextTick()
    expect(wrapper.get('.reply-lane-finalizer').text()).toBe('收尾')
    wrapper.unmount()
  })

  it('gives a selected reply more room without hiding its neighbours or remounting them', async () => {
    const { wrapper } = await setup()
    const replies = wrapper.get('.parallel-replies')
    const codex = wrapper.get('.reply-lane[data-kind="codex"]')
    const scroller = codex.get('.reply-lane-scroll').element
    scroller.scrollTop = 123
    expect(replies.element.style.getPropertyValue('--reply-split-x')).toBe('0.5')
    await codex.get('button.reply-lane-identity').trigger('click')
    expect(replies.attributes('data-count')).toBe('4')
    expect(wrapper.findAll('.reply-lane').every(lane => lane.isVisible())).toBe(true)
    expect(Number(replies.element.style.getPropertyValue('--reply-split-x'))).toBeGreaterThan(0.5)
    expect(Number(replies.element.style.getPropertyValue('--reply-split-y'))).toBeGreaterThan(0.5)
    expect(codex.get('.reply-lane-scroll').element).toBe(scroller)
    expect(scroller.scrollTop).toBe(123)
    expect(wrapper.get('.parallel-layout-reset').attributes('aria-pressed')).toBe('false')
    await wrapper.get('.parallel-layout-reset').trigger('click')
    expect(replies.element.style.getPropertyValue('--reply-split-x')).toBe('0.5')
    expect(replies.element.style.getPropertyValue('--reply-split-y')).toBe('0.5')
    wrapper.unmount()
  })

  it('supports keyboard resizing with lower bounds and restores the automatic proportions', async () => {
    const { wrapper } = await setup()
    const separator = wrapper.get('.parallel-resizer.vertical')
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect(Number(separator.attributes('aria-valuenow'))).toBeGreaterThan(50)
    await separator.trigger('keydown', { key: 'End' })
    expect(Number(separator.attributes('aria-valuenow'))).toBeLessThan(100)
    expect(wrapper.get('.parallel-replies').attributes('data-count')).toBe('4')
    await wrapper.get('.parallel-conversation').trigger('keydown', { key: 'Escape' })
    expect(Number(separator.attributes('aria-valuenow'))).toBe(50)
    wrapper.unmount()
  })

  it('appends a new question and continuation without remounting lanes or resetting manual proportions', async () => {
    const { wrapper, state, emitWorkspaceChanged } = await setup()
    const scroller = wrapper.get('.reply-lane-scroll').element
    await wrapper.get('.reply-lane-scroll').trigger('pointerdown')
    scroller.scrollTop = 123
    await wrapper.get('.parallel-resizer.vertical').trigger('keydown', { key: 'ArrowRight' })
    const split = wrapper.get('.parallel-resizer.vertical').attributes('aria-valuenow')
    state.messages.push(question('third'), ...kinds.map(kind => reply(`third-${kind}`, 'third', kind, 1, 'run-c')),
      ...kinds.map(kind => reply(`continue-${kind}`, 'third', kind, 2, 'run-c')))
    emitWorkspaceChanged()
    await flushPromises()
    expect(wrapper.get('.reply-lane-scroll').element).toBe(scroller)
    expect(scroller.scrollTop).toBe(123)
    expect(wrapper.get('.parallel-resizer.vertical').attributes('aria-valuenow')).toBe(split)
    expect(wrapper.get('.reply-lane[data-kind="codex"]').findAll('[data-message-id]').map(row => row.attributes('data-message-id')))
      .toEqual(['first', 'first-codex', 'second', 'second-codex', 'third', 'third-codex', 'continue-codex'])
    wrapper.unmount()
  })

  it('keeps a lane on historical messages after using its position rail', async () => {
    const frames = new Map()
    let sequence = 0
    vi.stubGlobal('requestAnimationFrame', callback => { frames.set(++sequence, callback); return sequence })
    vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
    const message = reply('live', 'q', 'codex')
    const wrapper = mount(ConversationReplyLane, {
      props: { kind: 'codex', messages: [question('q'), message], waiting: true, controller: {
        t, theme: ref('dark'), messageTraceKey: item => item.id,
        messageTraceStatus: () => 'running', runStatusLabel: status => status,
      } },
      global: { stubs: { ConversationMessageList: true } },
    })
    await flushPromises()
    const scroller = wrapper.get('.reply-lane-scroll').element
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 400 } })
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    scroller.scrollTop = 300
    await wrapper.get('.message-position-rail button').trigger('click')
    await wrapper.setProps({ messages: [question('q'), { ...message, content: 'New streaming content' }] })
    for (const [id, callback] of frames) { frames.delete(id); callback() }
    expect(scroller.scrollTop).toBe(300)
    wrapper.unmount()
  })

  it('shows pending status for a fresh turn even when a model has older completed answers', async () => {
    const { wrapper, state, emitWorkspaceChanged } = await setup()
    state.messages.push(question('pending'))
    state.runningGroupIds = ['parallel']
    state.runs = [{ runId: 'new-run', groupId: 'parallel', threadRootId: 'pending', targetKinds: kinds,
      currentRound: 1, mode: 'manual', agentRuns: [] }]
    emitWorkspaceChanged()
    await flushPromises()
    const lane = wrapper.get('.reply-lane[data-kind="codex"]')
    expect(lane.get('.reply-lane-status').attributes('data-status')).toBe('queued')
    expect(lane.get('.reply-lane-empty').text()).toContain('Waiting')
    expect(lane.find('#message-first-codex').exists()).toBe(true)
    wrapper.unmount()
  })
})
