import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Activity from '../../components/ConversationActivityIndicator.vue'
import { setLocale } from '../../i18n.js'

const message = (events = [], status = 'running', content = '') => ({ id: 'live', provisional: true, content,
  liveAgentRun: { status, events } })
const tool = { id: 'command', seq: 1, type: 'tool_start', title: 'command', summary: 'node inspect-project.cjs --verbose', status: 'running' }
const result = { ...tool, seq: 2, type: 'tool_result_summary', status: 'completed', detail: 'Ready' }

beforeEach(() => setLocale('zh'))
afterEach(() => vi.useRealTimers())

describe('continuous reply feedback', () => {
  it('shows one nearby stop action and acknowledges stopping even during a tool call', async () => {
    const wrapper = mount(Activity, { props: { message: message([tool]), canStop: true } })
    await wrapper.get('.conversation-activity-stop').trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
    await wrapper.setProps({ stopping: true })
    expect(wrapper.attributes('data-phase')).toBe('stopping')
    expect(wrapper.text()).toBe('正在停止…')
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    await wrapper.setProps({ message: message([tool], 'stopped') })
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('distinguishes WorkBuddy startup, first output and native terminal cleanup', async () => {
    const wrapper = mount(Activity, { props: { message: { ...message(), agentKind: 'workbuddy' } } })
    expect(wrapper.text()).toBe('等待 WorkBuddy 响应…')
    const ready = { id: 'native-lifecycle', type: 'status', title: 'agent_ready', status: 'running' }
    await wrapper.setProps({ message: { ...message([ready]), agentKind: 'workbuddy' } })
    expect(wrapper.text()).toBe('WorkBuddy 已启动，等待首条输出…')
    const thinking = { type: 'reasoning_summary', status: 'running' }
    await wrapper.setProps({ message: { ...message([ready, thinking]), agentKind: 'workbuddy' } })
    expect(wrapper.text()).toBe('正在思考…')
    const finishing = { ...ready, title: 'agent_result_received', seq: 2 }
    await wrapper.setProps({ message: message([finishing], 'running', 'The answer') })
    expect(wrapper.text()).toBe('回复已返回，正在收尾…')
    await wrapper.setProps({ message: message([finishing], 'completed', 'The answer') })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('reports silence without mistaking timing records for output and clears it on progress', async () => {
    vi.useFakeTimers()
    const wrapper = mount(Activity, { props: { message: message([], 'running', 'A partial answer') } })
    await vi.advanceTimersByTimeAsync(31000)
    expect(wrapper.get('.conversation-activity-silence').text()).toContain('31 秒暂未收到新进展')
    await wrapper.setProps({ message: message([{ type: 'status', title: 'timing_activity', summary: '0', seq: 1 }], 'running', 'A partial answer') })
    expect(wrapper.find('.conversation-activity-silence').exists()).toBe(true)
    await wrapper.setProps({ message: message([], 'running', 'A partial answer continues') })
    expect(wrapper.find('.conversation-activity-silence').exists()).toBe(false)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not claim to be streaming an old paragraph after a subsequent tool result', () => {
    const wrapper = mount(Activity, { props: { message: message([tool, result], 'running', 'An earlier paragraph') } })
    expect(wrapper.text()).toBe('正在思考…')
    wrapper.unmount()
  })

  it('hands preparation to thinking, tool activity, thinking again and streaming without a blank state', async () => {
    vi.useFakeTimers()
    const wrapper = mount(Activity, { props: { preparing: true } })
    expect(wrapper.text()).toBe('正在准备…')
    const row = wrapper.get('[role="status"]').element
    await wrapper.setProps({ preparing: false, message: message() })
    expect(wrapper.text()).toBe('正在思考…')
    await wrapper.setProps({ message: message([tool]) })
    expect(wrapper.text()).toBe('正在执行命令')
    expect(wrapper.text()).not.toContain('inspect-project')
    await wrapper.setProps({ message: message([tool, result]) })
    expect(wrapper.text()).toBe('正在思考…')
    expect(wrapper.get('[role="status"]').element).toBe(row)
    await wrapper.setProps({ message: message([tool, result], 'running', 'The reply') })
    expect(wrapper.text()).toBe('正在回复')
    expect(vi.getTimerCount()).toBe(1)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows observed elapsed time during a long response and stops its single timer on completion', async () => {
    vi.useFakeTimers()
    const wrapper = mount(Activity, { props: { message: { ...message(), liveAgentRun: { status: 'running', events: [], startedAt: Date.now() } } } })
    expect(wrapper.find('time').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(16000)
    expect(wrapper.get('time').text()).toBe('已运行 16 秒')
    await wrapper.setProps({ message: message([], 'completed') })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })

  it('continues thinking after a public progress paragraph without treating it as a final answer', async () => {
    const event = { seq: 1, type: 'commentary', summary: 'I found the file.' }
    const wrapper = mount(Activity, { props: { message: message([event], 'running', event.summary) } })
    expect(wrapper.text()).toBe('正在思考…')
    await wrapper.setProps({ message: message([event], 'running', event.summary + '\nFinal answer') })
    expect(wrapper.text()).toBe('正在回复')
    wrapper.unmount()
  })

  it.each(['completed', 'succeeded', 'failed', 'timeout', 'stopped', 'cancelled', 'interrupted', 'partial', 'budget-exhausted', 'circuit-breaker'])(
    'removes busy feedback after %s even when a retained tool still says running', status => {
      const wrapper = mount(Activity, { props: { message: message([tool], status) } })
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
      expect(wrapper.find('.conversation-activity-dot').exists()).toBe(false)
      wrapper.unmount()
    })

  it('reports queued and confirmation states honestly and follows English locale changes', async () => {
    const wrapper = mount(Activity, { props: { message: message([], 'queued') } })
    expect(wrapper.text()).toBe('排队中')
    expect(wrapper.attributes('data-busy')).toBe('false')
    await wrapper.setProps({ message: message([tool]), waitingForInput: true })
    expect(wrapper.text()).toBe('等待你的确认')
    expect(wrapper.attributes('data-busy')).toBe('false')
    setLocale('en')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toBe('Waiting for your confirmation')
    await wrapper.setProps({ waitingForInput: false })
    expect(wrapper.text()).toBe('Running a command')
    wrapper.unmount()
  })

  it('distinguishes reconnecting and actionable errors from thinking', async () => {
    const retry = { type: 'warning', seq: 1, status: 'waiting', summary: 'Reconnecting... 1/5 (network)' }
    const wrapper = mount(Activity, { props: { message: message([retry]) } })
    expect(wrapper.text()).toBe('正在重新连接…')
    await wrapper.setProps({ message: message([{ ...retry, summary: 'API 403 insufficient balance' }]) })
    expect(wrapper.text()).toBe('需要处理后继续')
    expect(wrapper.attributes('data-busy')).toBe('false')
    wrapper.unmount()
  })

  it('pairs matching legacy tool events without hiding another still-running operation', () => {
    const { id, ...legacyTool } = tool
    const { id: resultId, ...legacyResult } = result
    const wrapper = mount(Activity, { props: { message: message([legacyTool, legacyResult]) } })
    expect(wrapper.text()).toBe('正在思考…')
    wrapper.unmount()
    const active = mount(Activity, { props: { message: message([{ ...tool, id: 'other' }, tool, result]) } })
    expect(active.text()).toBe('正在执行命令')
    active.unmount()
  })
})
