import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import HistoryMessage from '../../components/HistoryMessage.vue'
import { splitHistoryContext } from '../../historyContext.js'
import { setLocale } from '../../i18n.js'

const sources = [{ messageId: 'decision', title: 'Arm', role: 'user', createdAt: '2026-11-29',
  start: 0, text: 'ESP32 selected. STM32 is an alternative.' }]
const content = 'Continue work\n\n<veil-history-context>\nHistorical evidence\n' + JSON.stringify(sources) + '\n</veil-history-context>'

it('shows the task and an expandable record of exactly the attached excerpts', async () => {
  setLocale('en')
  const wrapper = mount(HistoryMessage, { props: { content },
    global: { stubs: { MarkdownMessage: { props: ['content'], template: '<p>{{ content }}</p>' } } } })
  expect(wrapper.get('p').text()).toBe('Continue work')
  expect(wrapper.find('details').exists()).toBe(false)
  expect(wrapper.text()).not.toContain(sources[0].text)
  await wrapper.setProps({ showSources: true })
  expect(wrapper.get('summary').text()).toBe('Used 1 history excerpts')
  expect(wrapper.get('pre').text()).toBe(sources[0].text)
  const details = wrapper.get('details')
  details.element.open = true
  await details.trigger('keydown', { key: 'Escape' })
  expect(details.element.open).toBe(false)
  wrapper.unmount()
})

it('keeps conversation windows hidden while retaining both roles and rejects oversized payloads', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ ...sources[0], messageId: String(i), role: i % 2 ? 'agent' : 'user' }))
  const expanded = content.replace(JSON.stringify(sources), JSON.stringify(rows))
  expect(splitHistoryContext(expanded).sources).toHaveLength(8)
  expect(splitHistoryContext(expanded).text).toBe('Continue work')
  expect(splitHistoryContext('x'.repeat(20000) + expanded).sources).toHaveLength(0)
})

it('keeps malformed or unsupported history markup visible as ordinary text', () => {
  for (const value of ['plain text', content.replace('decision', 'different'), content.replace('"user"', '"system"')]) {
    const parsed = splitHistoryContext(value)
    if (value.includes('"system"') || value === 'plain text') expect(parsed).toEqual({ text: value, sources: [] })
    else expect(parsed.sources[0].messageId).toBe('different')
  }
  expect(splitHistoryContext(content.replace(JSON.stringify(sources), '{bad json}')).text)
    .toBe(content.replace(JSON.stringify(sources), '{bad json}'))
})
