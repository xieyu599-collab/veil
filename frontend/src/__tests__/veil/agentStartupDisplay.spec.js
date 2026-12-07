import {ref,nextTick} from 'vue'
import {mount,flushPromises} from '@vue/test-utils'
import {beforeEach,expect,it,vi} from 'vitest'
import {useAgentCatalog} from '../../composables/useAgentCatalog.js'
import {readAgentDisplayCache,saveAgentDisplayCache} from '../../agent-display-cache.js'
import Home from '../../components/HomeDashboard.vue'
import {setLocale,t} from '../../i18n.js'
beforeEach(()=>{localStorage.clear();setLocale('en')})
it('caches only a display roster; cached availability and credentials never authorize a call',()=>{
 saveAgentDisplayCache([{kind:'codex',installed:true,ready:true,executable:'private',token:'secret',available:true}])
 expect(readAgentDisplayCache()).toEqual([{kind:'codex',installed:true}])
 expect(localStorage.getItem('veil-agent-display-v1')).not.toMatch(/private|secret|available|ready/)
 const catalog=useAgentCatalog({activeGroup:ref(null),directGroupsFor:()=>[],installCatalog:ref({agents:[]}),snapshot:ref({agents:[]}),discovering:ref(true),theme:ref('dark'),t})
 expect(catalog.sidebarAgents.value.map(a=>a.kind)).toContain('codex')
 expect(catalog.readyAgents.value).toHaveLength(0)
 expect(catalog.agentState(catalog.sidebarAgents.value[0]).label).toBe('Checking')
})
it('an explicitly missing or hidden live Agent supersedes the remembered roster',()=>{
 saveAgentDisplayCache([{kind:'codex',installed:true}])
 const snapshot=ref({agents:[{kind:'codex',installed:false,available:false}]}),discovering=ref(false)
 const c=useAgentCatalog({activeGroup:ref(null),directGroupsFor:()=>[],installCatalog:ref({agents:[]}),snapshot,discovering,theme:ref('dark'),t})
 expect(c.sidebarAgents.value.map(a=>a.kind)).not.toContain('codex')
 expect(c.agentState(c.mergedCatalog.value.find(a=>a.kind==='codex')).label).toBe('Not installed')
})
it('retains a draft and refuses dispatch to an unverified selection, but permits a verified member while others load',async()=>{
 const startTask=vi.fn().mockResolvedValue(true),agent={kind:'codex',label:'Codex'}
 localStorage.setItem('veil-home-workdir','E:/work')
 const w=mount(Home,{props:{groups:[],readyAgents:[],candidateAgents:[agent],discovering:true,defaultDirectory:'E:/work',pickDirectory:vi.fn(),startTask}})
 expect(w.find('.home-workspace-state').exists()).toBe(false)
 expect(w.find('.home-task-no-agents').exists()).toBe(false)
 await w.get('textarea').setValue('Keep this task')
 await w.get('form').trigger('submit');await flushPromises()
 expect(startTask).not.toHaveBeenCalled();expect(w.get('textarea').element.value).toBe('Keep this task')
 await w.setProps({readyAgents:[agent]});await nextTick()
 await w.get('form').trigger('submit');await flushPromises()
 expect(startTask).toHaveBeenCalledOnce()
 w.unmount()
})
