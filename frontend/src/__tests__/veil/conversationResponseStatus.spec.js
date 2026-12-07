import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationResponseStatus from '../../components/ConversationResponseStatus.vue'
import { setLocale } from '../../i18n.js'

const current = Date.parse('2026-11-11T10:00:00Z')
const waiting = (overrides = {}) => ({ id: 'reply', content: '',
  liveAgentRun: { status: 'running', startedAt: current - 12000, events: [] }, ...overrides })

beforeEach(() => { setLocale('zh'); vi.useFakeTimers(); vi.setSystemTime(current) })
afterEach(() => vi.useRealTimers())

describe('response processing status', () => {
  it('shows a localized failure reason on a terminal live reply, even without timing data', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: {
      id: 'blocked', role: 'agent', content: '', liveAgentRun: {
        status: 'failed', context: { failureCode: 'LOCAL_AGENT_SAFETY_BLOCKED' },
      },
    } } })
    expect(wrapper.get('[role="alert"]').text()).toContain('上游安全系统')
    expect(vi.getTimerCount()).toBe(0)
    setLocale('en')
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[role="alert"]').text()).toContain('will not retry automatically')
    await wrapper.setProps({ message: { id: 'history', role: 'agent', trace: {
      status: 'failed', context: { failureCode: 'LOCAL_AGENT_HISTORY_INCOMPLETE' },
    } } })
    expect(wrapper.get('[role="alert"]').text()).toContain('missing a previous tool result')
    await wrapper.setProps({ message: { ...wrapper.props('message'), role: 'system' } })
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })
  it('keeps readable progress mounted inline without an outer disclosure while tool details stay folded', async () => {
    const message = waiting({ liveAgentRun: { status: 'running', startedAt: current - 12000,
      events: [{ type: 'commentary', summary: 'Inspecting the project.' }] } })
    const wrapper = mount(ConversationResponseStatus, { props: { message, inlineProcess: true },
      slots: { default: '<p class="progress">Inspecting the project.</p><details><summary>Read files</summary><pre>Details</pre></details>' } })
    const progress = wrapper.get('.progress').element
    expect(wrapper.find('.response-process-details').exists()).toBe(false)
    expect(wrapper.get('.response-process-flow').text()).toContain('Inspecting the project.')
    expect(wrapper.get('details').element.open).toBe(false)
    await wrapper.setProps({ message: { ...message, content: 'Finished.',
      liveAgentRun: { ...message.liveAgentRun, status: 'completed', finishedAt: current } } })
    expect(wrapper.get('.progress').element).toBe(progress)
    wrapper.unmount()
  })
  it('keeps measured stage durations folded and separate from the activity stream', () => {
    const wrapper=mount(ConversationResponseStatus,{props:{message:waiting({liveAgentRun:{status:'running',startedAt:current-12000,events:[{type:'status',title:'timing_queue',summary:'2100'},{type:'status',title:'timing_output',summary:'3400'}]}})}})
    expect(wrapper.get('.response-timings').attributes('open')).toBeUndefined()
    expect(wrapper.get('.response-timings').text()).toContain('2.1s')
    expect(wrapper.get('.trace-waiting-output').text()).toBe('思考中')
    wrapper.unmount()
  })
  it('reports silence honestly and clears the notice on new progress', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: waiting() } })
    await vi.advanceTimersByTimeAsync(61000)
    expect(wrapper.get('.response-no-progress').text()).toContain('暂未收到新的进展')
    await wrapper.setProps({message:waiting({liveAgentRun:{status:'running',startedAt:current-12000,events:[{type:'commentary',seq:1,summary:'Located the launcher.'}]}})})
    expect(wrapper.find('.response-no-progress').exists()).toBe(false)
    wrapper.unmount()
  })
  it('restores measured durations from the persisted reply after reopening',()=>{
    const wrapper=mount(ConversationResponseStatus,{props:{message:{id:'saved',content:'Done',trace:{status:'completed',context:{timings:{queue:1200,execution:3400}},events:[]}}}})
    expect(wrapper.get('.response-timings').text()).toContain('3.4s')
    wrapper.unmount()
  })
  it('shows a single quiet waiting label and releases its progress timer', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: waiting() } })
    expect(wrapper.find('time').exists()).toBe(false)
    expect(wrapper.get('.trace-waiting-output').text()).toBe('思考中')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.text()).toBe('思考中')
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts counting when a queued model begins execution', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: waiting({
      liveAgentRun: { status: 'queued', startedAt: current - 90000 },
    }) } })
    expect(wrapper.text()).toBe('排队中')
    expect(vi.getTimerCount()).toBe(0)
    await wrapper.setProps({ message: waiting({ liveAgentRun: { status: 'running', startedAt: current } }) })
    expect(wrapper.text()).toBe('思考中')
    expect(wrapper.find('time').exists()).toBe(false)
    wrapper.unmount()
  })

  it('changes to replying and freezes the saved total when finished', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: waiting({ content: 'Hello' }) } })
    expect(wrapper.get('.trace-waiting-output').text()).toBe('正在回复')
    await wrapper.setProps({ message: { id: 'reply', content: 'Done', elapsedMs: 85000, trace: { status: 'completed' } } })
    expect(wrapper.text()).toBe('已处理 1分钟25秒')
    expect(wrapper.find('.is-active').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.text()).toBe('已处理 1分钟25秒')
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })

  it('restores legacy durations and formats hours and English labels', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: {
      content: 'Done', metadata: { elapsedMs: 3725000 }, trace: { status: 'completed' },
    } } })
    expect(wrapper.text()).toBe('已处理 1小时2分钟5秒')
    setLocale('en')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toBe('Processed in 1h 2m 5s')
    wrapper.unmount()
  })

  it.each([['failed', '处理失败'], ['timeout', '处理失败'], ['partial', '部分完成'], ['stopped', '已中断'], ['interrupted', '已中断']])('stops animation for %s', (status, label) => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: {
      content: '', liveAgentRun: { status, startedAt: current - 12000, finishedAt: current },
    } } })
    expect(wrapper.text()).toBe(`${label} · 用时 12秒`)
    expect(wrapper.find('.is-active').exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })

  it('uses each conversation start when switching messages and remounting', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: waiting() } })
    await wrapper.setProps({ message: waiting({ id: 'second', liveAgentRun: {
      status: 'running', startedAt: new Date(current - 5000).toISOString(),
    } }) })
    expect(wrapper.text()).toBe('思考中')
    wrapper.unmount()
    const reopened = mount(ConversationResponseStatus, { props: { message: waiting() } })
    expect(reopened.text()).toBe('思考中')
    reopened.unmount()
  })

  it('leaves the current tool label to the activity row and shows replying once text arrives', async () => {
    const message = waiting({ liveAgentRun: { status: 'running', startedAt: current - 12000,
      events: [{ type: 'tool_start', title: 'Bash', summary: 'npm test', status: 'running' }] } })
    const wrapper = mount(ConversationResponseStatus, { props: { message } })
    expect(wrapper.find('.trace-waiting-output').exists()).toBe(false)
    expect(wrapper.find('time').exists()).toBe(false)
    await wrapper.setProps({ message: { ...message, content: 'Answer', liveAgentRun: { ...message.liveAgentRun,
      events: [{ type: 'tool_result_summary', title: 'Bash', summary: 'npm test', status: 'completed' }] } } })
    expect(wrapper.get('.trace-waiting-output').text()).toBe('正在回复')
    wrapper.unmount()
  })

  it('handles older replies with missing or invalid durations', () => {
    for (const elapsedMs of [undefined, null, '', -1, 'invalid']) {
      const wrapper = mount(ConversationResponseStatus, { props: { message: { content: 'Done', elapsedMs, trace: { status: 'completed' } } } })
      expect(wrapper.find('.response-status').exists()).toBe(false)
      wrapper.unmount()
    }
  })

  it('folds actual progress before the answer, lazily mounts history and closes with Escape', async () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: {
      id: 'saved', content: 'The answer', elapsedMs: 85000,
      trace: { status: 'completed', events: [{ type: 'commentary', summary: 'Reading the image' }] },
    } }, slots: { default: '<p class="history">Reading the image</p>' } })
    expect(wrapper.get('summary').text()).toBe('处理过程1分钟25秒')
    expect(wrapper.find('.history').exists()).toBe(false)
    const details = wrapper.get('details')
    details.element.open = true
    await details.trigger('toggle')
    expect(wrapper.get('.history').text()).toBe('Reading the image')
    await details.trigger('keydown', { key: 'Escape' })
    expect(details.element.open).toBe(false)
    expect(wrapper.find('.history').exists()).toBe(false)
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })

  it('shows the actual current action without duplicate thinking and preserves disclosure during updates', async () => {
    const message = waiting({ liveAgentRun: { status: 'running', startedAt: current,
      events: [{ id: 'read', type: 'tool_start', title: 'Read', summary: 'src/app.js', status: 'running' }] } })
    const wrapper = mount(ConversationResponseStatus, { props: { message }, slots: { default: '<p class="history">Tool history</p>' } })
    expect(wrapper.get('summary').text()).toBe('正在读取 src/app.js')
    expect(wrapper.find('.trace-waiting-output').exists()).toBe(false)
    const details = wrapper.get('details')
    details.element.open = true
    await details.trigger('toggle')
    await wrapper.setProps({ message: { ...message, content: 'Answer', liveAgentRun: { ...message.liveAgentRun,
      events: [{ id: 'read', type: 'tool_result_summary', title: 'Read', summary: 'src/app.js', status: 'completed' }] } } })
    expect(details.element.open).toBe(true)
    await wrapper.setProps({ message: { id: 'other', content: 'Done', trace: { status: 'completed', events: [{ type: 'commentary', summary: 'Other progress' }] } } })
    expect(wrapper.find('.history').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps actionable warnings visible when history is folded and does not classify answer text as progress', () => {
    const wrapper = mount(ConversationResponseStatus, { props: { message: { content: 'I will read the file.', trace: { status: 'completed', events: [] } } }, slots: { default: '<p>History</p>' } })
    expect(wrapper.find('details').exists()).toBe(false)
    wrapper.unmount()
    const warning = mount(ConversationResponseStatus, { props: { message: waiting({liveAgentRun:{status:'waiting',events:[{type:'warning',summary:'Permission denied. Check access.',status:'waiting'}]}}) }, slots: { default: '<p>History</p>' } })
    expect(warning.get('[role="alert"]').text()).toContain('Permission denied')
    warning.unmount()
  })
})
