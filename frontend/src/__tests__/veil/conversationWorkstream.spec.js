import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConversationWorkstream from '../../components/ConversationWorkstream.vue'
import * as markdown from '../../markdown.js'
import { messageWorkstreamEvents, workstreamAnswer } from '../../conversationTimelineModel.js'
import { setLocale } from '../../i18n.js'
import { actionLabel, executionEvents, hasNoMatches, workstreamPreview } from '../../workstreamPresentation.js'

beforeEach(() => setLocale('en'))
afterEach(() => vi.restoreAllMocks())

describe('conversation workstream', () => {
  it.each(['commentary', 'plan', 'reasoning_summary'])('renders public %s Markdown including tables, code and mentions', async type => {
    const summary = '## Verified mapping\n\n**Cross-origin** uses `ticket`.\n\n| Item | Value | Source |\n|---|---|---|\n| H5 | `https://example.edu.cn:8081/attendance` | `INDEX.md:10` |\n\n- Check the callback\n\n@pi can review.\n\n```text\n## literal heading\n**literal markers**\n```'
    const wrapper = mount(ConversationWorkstream, { props: {
      events: [{ id: 'public', seq: 1, type, summary }], inlineTools: true, status: 'running',
      mentionProfiles: [{ kind: 'pi', label: 'Pi Agent' }],
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value,
    } })
    await flushPromises()
    const body = wrapper.get('.workstream-narrative-content .markdown-body')
    expect(body.get('h2').text()).toBe('Verified mapping')
    expect(body.get('strong').text()).toBe('Cross-origin')
    expect(body.findAll('th').map(cell => cell.text())).toEqual(['Item', 'Value', 'Source'])
    expect(body.get('tbody td code').text()).toBe('https://example.edu.cn:8081/attendance')
    expect(body.get('ul li').text()).toBe('Check the callback')
    expect(body.get('[data-agent-kind="pi"]').text()).toBe('@pi')
    expect(body.get('pre code').text()).toContain('## literal heading\n**literal markers**')
    expect(body.get('pre').find('h2').exists()).toBe(false)
    expect(body.findAll('.code-copy-button')).toHaveLength(1)
    wrapper.unmount()
  })

  it('sanitizes HTML and links inside public progress without changing code samples', () => {
    const wrapper = mount(ConversationWorkstream, { props: {
      events: [{ type: 'commentary', summary: '<img src=x onerror="alert(1)">\n\n<script>alert(2)</script>\n\n[unsafe](javascript:alert(3))\n\n`**literal**`' }],
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value,
    } })
    const body = wrapper.get('.markdown-body')
    expect(body.find('script').exists()).toBe(false)
    expect(body.get('img').attributes('onerror')).toBeUndefined()
    expect(body.get('a').attributes('href')).toBeUndefined()
    expect(body.get('code').text()).toBe('**literal**')
    wrapper.unmount()
  })

  it('keeps finished progress Markdown cached and its DOM intact as tools and the current segment update', async () => {
    const parse = vi.spyOn(markdown, 'renderMarkdown')
    const saved = { id: 'saved', seq: 1, type: 'commentary', summary: '## Checked\n\n```js\nconst ready = true\n```' }
    const tool = { id: 'read', seq: 2, type: 'tool_start', title: 'read_file', summary: 'src/app.js', status: 'running' }
    const live = { id: 'live', firstSeq: 3, seq: 3, type: 'commentary', summary: '**Checking** the callback.' }
    const wrapper = mount(ConversationWorkstream, { props: { events: [saved, tool, live], inlineTools: true, status: 'running',
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value } })
    await flushPromises()
    const heading = wrapper.get('h2').element, code = wrapper.get('pre code').element
    const button = wrapper.get('.code-copy-button').element
    const completedParses = parse.mock.calls.filter(([text]) => text === saved.summary).length
    expect(completedParses).toBe(1)
    await wrapper.setProps({ events: [{ ...saved }, { ...tool, seq: 4, type: 'tool_result_summary', status: 'completed' },
      { ...live, seq: 5, summary: '**Checking** the callback. Found the route.' }] })
    await flushPromises()
    expect(wrapper.text()).toContain('Found the route.')
    expect(parse.mock.calls.filter(([text]) => text === saved.summary)).toHaveLength(completedParses)
    expect(wrapper.get('h2').element).toBe(heading)
    expect(wrapper.get('pre code').element).toBe(code)
    expect(wrapper.get('.code-copy-button').element).toBe(button)
    wrapper.unmount()
  })

  it('accepts incomplete streamed Markdown and renders the completed table and code fence on update', async () => {
    const event = { id: 'stream', firstSeq: 1, seq: 1, type: 'commentary', summary: '## Mapping\n\n| Item | Source |\n|---' }
    const wrapper = mount(ConversationWorkstream, { props: { events: [event], inlineTools: true, status: 'running',
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value } })
    expect(wrapper.get('h2').text()).toBe('Mapping')
    await wrapper.setProps({ events: [{ ...event, seq: 2, summary: event.summary + '|---|\n| H5 | `INDEX.md:10` |\n\n```text\n**keep this literal**' }] })
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.get('pre code').text()).toContain('**keep this literal**')
    await wrapper.setProps({ events: [{ ...event, seq: 3, summary: event.summary + '|---|\n| H5 | `INDEX.md:10` |\n\n```text\n**keep this literal**\n```\n\n**Done**' }] })
    await flushPromises()
    expect(wrapper.get('strong').text()).toBe('Done')
    expect(wrapper.findAll('.code-copy-button')).toHaveLength(1)
    wrapper.unmount()
  })

  it('retains separate operation stages without exposing commands or moving their disclosures on completion', async () => {
    const events = [
      { id: 'read', seq: 1, type: 'tool_result_summary', title: 'read_file', summary: 'src/app.js', status: 'completed' },
      { id: 'search', seq: 2, type: 'tool_result_summary', title: 'search', summary: 'rg target src', status: 'completed' },
      { id: 'command', seq: 3, type: 'tool_start', title: 'command', summary: 'powershell -NoProfile -Command very-long-script', status: 'running' },
    ]
    const wrapper = mount(ConversationWorkstream, { props: { events, inlineTools: true, status: 'running',
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value } })
    expect(wrapper.findAll('.worklog-headline').map(row => row.text())).toEqual(['Read files · 1', 'Search workspace · 1', 'Run commands · 1'])
    expect(wrapper.text()).not.toContain('very-long-script')
    const details = wrapper.findAll('details')[2]
    details.element.open = true; await details.trigger('toggle')
    await wrapper.setProps({ events: [...events, { ...events[2], seq: 4, type: 'tool_result_summary', status: 'completed' }] })
    expect(wrapper.findAll('details')[2].element).toBe(details.element)
    expect(details.element.open).toBe(true)
    expect(wrapper.text()).toContain('very-long-script')
    wrapper.unmount()
  })
  it('shows inline tools even with one progress paragraph and preserves disclosure state while streaming', async () => {
    const events = [{ id: 'p', seq: 1, type: 'commentary', summary: 'Reading files.\nChecking the launcher.' },
      { id: 'tool', seq: 2, type: 'tool_start', title: 'command', summary: 'npm test', status: 'running' }]
    const wrapper = mount(ConversationWorkstream, { props: { events, inlineTools: true, status: 'running',
      typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: value => value } })
    const paragraph = wrapper.get('.workstream-narrative-content p').element
    const details = wrapper.get('.execution-details')
    expect(details.element.open).toBe(false)
    details.element.open = true
    await details.trigger('toggle')
    expect(wrapper.find('.worklog-open-details').exists()).toBe(true)
    await wrapper.setProps({ events: [...events, { id: 'tool', seq: 3, type: 'tool_result_summary', title: 'command', summary: 'npm test', status: 'completed' }] })
    expect(wrapper.get('.execution-details').element).toBe(details.element)
    expect(wrapper.get('.execution-details').element.open).toBe(true)
    expect(wrapper.get('.workstream-narrative-content p').element).toBe(paragraph)
    details.element.open = false
    await details.trigger('toggle')
    expect(wrapper.find('.worklog-open-details').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps active reconnection progress visible inline without presenting it as an action-required alert', () => {
    const wrapper = mount(ConversationWorkstream, { props: { inlineTools: true, status: 'running',
      events: [{ type: 'warning', status: 'waiting', summary: 'Reconnecting... 2/5 (request timed out)' }],
      typeLabel: () => 'Warning', eventTitle: event => event.title, statusLabel: value => value } })
    expect(wrapper.get('[role="status"]').text()).toContain('Reconnecting')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
  })
  it('does not misclassify a Python document script as a search because of its source code',()=>{
    expect(actionLabel({type:'tool_start',title:'command',summary:'python -c "from docx import Document; search = True"',status:'running'})).toMatch(/Running/)
    expect(messageWorkstreamEvents({trace:{events:[{type:'status',title:'timing_queue',summary:'120'}]}})).toEqual([])
  })
  it('orders live lifecycle updates by their first occurrence and avoids repeated narration', () => {
    const message = { content: 'Checking files\nFinal answer', liveAgentRun: { events: [
      { type: 'tool_result_summary', firstSeq: 2, seq: 4, title: 'Read', status: 'completed' },
      { type: 'commentary', seq: 1, summary: 'Checking files' },
    ] } }
    expect(messageWorkstreamEvents(message).map(event => event.type)).toEqual(['commentary', 'tool_result_summary'])
    expect(workstreamAnswer(message)).toBe('Final answer')
    expect(workstreamAnswer({ ...message, content: 'A different answer' })).toBe('A different answer')
    expect(workstreamAnswer({ content: 'Checking files', trace: { events: [{ type: 'commentary', summary: 'Checking files' }] } })).toBe('Checking files')
  })

  it('shows narration while tool activity is handled by the single disclosure', async () => {
    const message = { trace: { steps: [{ type: 'commentary', summary: 'Checking' }, { type: 'tool_start', title: 'Read', detail: 'Details', status: 'running' }] } }
    const wrapper = mount(ConversationWorkstream, { props: { events: messageWorkstreamEvents(message), typeLabel: () => 'Tool', eventTitle: event => event.title, statusLabel: status => status } })
    expect(wrapper.text()).toContain('Checking')
    expect(wrapper.text()).not.toContain('Reading files')
    expect(wrapper.text()).not.toContain('Details')
    expect(wrapper.find('details').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows the current operation while keeping completed attempts in execution history', async () => {
    const wrapper = mount(ConversationWorkstream, { props: {
      events: [
        { id: 'a', type: 'tool_result_summary', title: 'read_file', summary: 'Read: file_path: src/app.js', status: 'completed', detail: 'const ready = true' },
        { id: 'b', type: 'tool_result_summary', title: 'search', summary: 'Bash: operation: rg target src', status: 'completed' },
        { id: 'c', type: 'tool_start', title: 'Bash', summary: 'Bash: operation: npm test', status: 'running' },
        { id: 'd', type: 'tool_result_summary', title: 'Bash', summary: 'Bash: operation: npm run build', status: 'failed', detail: 'Missing module' },
      ], typeLabel: () => 'Tool result', eventTitle: event => event.title, statusLabel: status => status,
    } })
    expect(wrapper.text()).not.toContain('Read files (1), Searched (1)')
    expect(wrapper.text()).not.toContain('Running npm test')
    expect(wrapper.text()).not.toContain('Could not finish: npm run build')
    expect(wrapper.text()).not.toContain('Tool result')
    expect(wrapper.findAll('.trace-inline-event-body')).toHaveLength(0)
    expect(wrapper.findAll('.worklog-event')).toHaveLength(0)
    setLocale('zh')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('正在执行 npm test')
    await wrapper.setProps({ status: 'completed' })
    expect(wrapper.find('.conversation-workstream').exists()).toBe(false)
    wrapper.unmount()
  })

  it('removes stale waiting warnings after completion without changing recorded events', () => {
    const events = [{ type: 'warning', title: 'Warning', status: 'waiting' },
      { type: 'tool_result_summary', title: 'tool', status: 'completed' }]
    expect(workstreamPreview(events, 'completed')).toEqual([])
    expect(executionEvents(events)).toEqual([])
    expect(events[0].status).toBe('waiting')
  })

  it('keeps unresolved quota and permission errors visible and hides recovered alerts', () => {
    const event = { type: 'warning', status: 'waiting', summary: 'API 403 insufficient credit balance' }
    expect(workstreamPreview([event], 'failed')[0].status).toBe('failed')
    expect(workstreamPreview([event], 'running')).toContain(event)
    expect(workstreamPreview([event, { type: 'tool_result_summary', title: 'Read', status: 'completed' }], 'running')).toEqual([])
    expect(workstreamPreview([event], 'completed')).toEqual([])
  })

  it('renders an actionable alert with its explanation', () => {
    const wrapper = mount(ConversationWorkstream, { props: { status: 'failed',
      events: [{ type: 'warning', status: 'waiting', summary: 'Insufficient quota. Add credit to continue.' }],
      typeLabel: () => 'Warning', eventTitle: event => event.title, statusLabel: status => status,
    } })
    expect(wrapper.get('[role="alert"]').text()).toContain('Insufficient quota')
    expect(wrapper.get('[role="alert"]').text()).toContain('Action needed')
    wrapper.unmount()
  })

  it('leaves active reconnection updates to the single activity row but exposes terminal connection errors', async () => {
    const wrapper = mount(ConversationWorkstream, { props: { status: 'running',
      events: [{ type: 'warning', status: 'waiting', summary: 'Reconnecting... 2/5 (request timed out)' }],
      typeLabel: () => 'Warning', eventTitle: event => event.title, statusLabel: status => status,
    } })
    expect(wrapper.find('.conversation-workstream').exists()).toBe(false)
    await wrapper.setProps({ status: 'failed' })
    expect(wrapper.get('[role="alert"]').text()).toContain('Reconnecting')
    wrapper.unmount()
  })

  it('only explains verified empty standalone searches as no matches', () => {
    const event = { type: 'tool_result_summary', status: 'failed', title: 'search', summary: 'Bash: operation: rg absent src', detail: 'Exit code: 1' }
    expect(hasNoMatches(event)).toBe(true)
    expect(hasNoMatches({ ...event, detail: 'Exit code: 2' })).toBe(false)
    expect(hasNoMatches({ ...event, detail: 'Exit code: 1\npermission denied' })).toBe(false)
    expect(hasNoMatches({ ...event, summary: 'Bash: operation: rg absent src; npm test' })).toBe(false)
    expect(hasNoMatches({ ...event, summary: 'Bash: operation: npm test' })).toBe(false)
  })
})
