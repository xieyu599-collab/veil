import {mount} from '@vue/test-utils'
import {beforeEach,expect,it} from 'vitest'
import {setLocale} from '../../i18n.js'
import Timeline from '../../components/ConversationHarnessTimeline.vue'
import {mountApp} from './app-test-harness.js'
beforeEach(()=>{localStorage.clear();localStorage.setItem('veil-onboarding-seen-v1','1');localStorage.setItem('veil-group-reading-mode','timeline');setLocale('en')})
const events=[{id:'r',seq:1,type:'reasoning_summary',status:'completed',summary:'Check the public API.'},
 {id:'cmd',seq:2,type:'tool_start',status:'running',title:'command',summary:'Probe the API'},
 {id:'cmd',seq:3,type:'tool_result_summary',status:'failed',title:'command',summary:'Probe the API',detail:'Exit code: 1\nConnection refused'}]
it('keeps public summaries and one expandable row per tool with a compact exit badge after completion',async()=>{
 const w=mount(Timeline,{props:{events,status:'completed'}})
 expect(w.findAll('li')).toHaveLength(2)
 expect(w.text()).toContain('Thinking summary')
 expect(w.get('.harness-exit').text()).toBe('Exit code 1')
 const details=w.get('details')
 expect(details.element.open).toBe(false)
 details.element.open=true
 expect(w.get('pre').text()).toContain('Connection refused')
 await details.trigger('keydown',{key:'Escape'})
 expect(details.element.open).toBe(false)
 await w.setProps({events:[...events,{id:'read',seq:4,type:'tool_result_summary',status:'completed',title:'read_file',summary:'sample.txt'}]})
 expect(w.findAll('details')).toHaveLength(2)
 w.unmount()
})
it('shows readable progress for both Harness and Codex while keeping tool details folded',async()=>{
 const {wrapper}=await mountApp(({state})=>{
  state.groups.push({id:'timeline-test',name:'Mixed models',conversationType:'group',agentKinds:['codex','deepseek-harness'],allowWrite:false,workdir:''})
  state.messages.push({id:'user',groupId:'timeline-test',role:'user',content:'Check the API',createdAt:'2026-11-12T01:00:00Z'},
   ...['codex','deepseek-harness'].map(kind=>({id:kind,groupId:'timeline-test',role:'agent',agentKind:kind,threadRootId:'user',content:'Final answer',createdAt:'2026-11-12T01:01:00Z',trace:{runId:'run',agentRunId:kind,status:'completed',events}})))
 })
 try{
  await wrapper.get('.conversation-link').trigger('click')
  const harness=wrapper.get('[data-message-id="deepseek-harness"]'),codex=wrapper.get('[data-message-id="codex"]')
  for (const row of [harness,codex]) {
   expect(row.find('.response-process-flow').exists()).toBe(true)
   expect(row.find('.response-process-details').exists()).toBe(false)
   expect(row.findAll('details').every(details=>!details.element.open)).toBe(true)
  }
  expect(harness.find('.harness-timeline').exists()).toBe(true)
  expect(harness.findAll('.harness-tool')).toHaveLength(1)
  expect(harness.find('.message-worklog').exists()).toBe(false)
  expect(codex.find('.harness-timeline').exists()).toBe(false)
  expect(codex.find('.message-worklog').exists()).toBe(true)
  expect(harness.find('.message-answer').text()).toContain('Final answer')
 }finally{wrapper.unmount();delete window.veilDesktop}
})

it('pairs legacy persisted starts and results without collapsing repeated command attempts',()=>{
 const saved=events.map(({id,seq,...event},index)=>({...event,evidenceId:`E-${index+1}`}))
 const retry=[{evidenceId:'E-4',type:'tool_start',title:'command',summary:'Probe the API',status:'partial'},
  {evidenceId:'E-5',type:'tool_result_summary',title:'command',summary:'Probe the API',status:'completed',detail:'Exit code: 0'}]
 const w=mount(Timeline,{props:{events:[...saved,...retry],status:'completed'}})
 expect(w.findAll('details')).toHaveLength(2)
 expect(w.findAll('.harness-exit')).toHaveLength(1)
 w.unmount()
})
