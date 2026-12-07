import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import Workstream from '../../components/ConversationWorkstream.vue'
it('retains progress paragraphs around collapsed tool groups after completion', () => {
  const events = [
    {type:'commentary',seq:1,summary:'Locate the startup script.'},
    {type:'tool_result_summary',seq:2,title:'command',summary:'Inspect launcher',status:'completed'},
    {type:'commentary',seq:3,summary:'Found the launcher; check the log.'},
    {type:'commentary',seq:4,summary:'The build warning interrupts startup.'},
    {type:'tool_result_summary',seq:5,title:'command',summary:'Verify corrected build',status:'completed'},
  ]
  const wrapper = mount(Workstream,{props:{events,status:'completed',typeLabel:v=>v,eventTitle:e=>e.title,statusLabel:v=>v}})
  expect(wrapper.findAll('.workstream-narrative-content p').map(p=>p.text())).toEqual([events[0].summary,events[2].summary,events[3].summary])
  expect(wrapper.findAll('.execution-details')).toHaveLength(2)
  expect(wrapper.findAll('.execution-details').every(d=>!d.element.open)).toBe(true)
  wrapper.unmount()
})
