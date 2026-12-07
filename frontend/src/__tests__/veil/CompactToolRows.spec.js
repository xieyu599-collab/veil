import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import Row from '../../components/ConversationWorklogEvent.vue'
const labels = { typeLabel:v=>v,eventTitle:e=>e.title,statusLabel:v=>v }
it('keeps successful operations compact and mounts output only when expanded', async () => {
  const w=mount(Row,{props:{...labels,event:{type:'tool_result_summary',title:'command',summary:'npm test',status:'completed',detail:'Exit code: 0\nTests passed'}}})
  expect(w.find('.worklog-status').exists()).toBe(false)
  expect(w.find('.compact-tool-issue').exists()).toBe(false)
  expect(w.find('pre').exists()).toBe(false)
  const details=w.get('details');details.element.open=true;await details.trigger('toggle')
  expect(w.get('pre').text()).toContain('Tests passed')
  await details.trigger('keydown',{key:'Escape'})
  expect(details.element.open).toBe(false)
  expect(w.find('pre').exists()).toBe(false)
  w.unmount()
})
it('omits placeholder reasoning and keeps real public summaries and failures', async () => {
  const w=mount(Row,{props:{...labels,event:{type:'reasoning_summary',title:'reasoning',status:'completed'}}})
  expect(w.find('li').exists()).toBe(false)
  await w.setProps({event:{type:'reasoning_summary',summary:'Found the launcher.',status:'completed'}})
  expect(w.find('li').exists()).toBe(true)
  await w.setProps({event:{type:'tool_result_summary',title:'command',summary:'npm test',status:'failed',detail:'Exit code: 2'}})
  expect(w.get('.compact-tool-issue').text()).toBe('failed')
  w.unmount()
})
