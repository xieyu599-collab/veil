const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { createConversationMemoryTools } = require('../../src/workspace/conversation-memory-tools.cjs')
const { saveMemorySettings } = require('../../src/workspace/personal-memory.cjs')
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'veil-read-tools-'))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  const workspace = {storagePath:path.join(root,'state.json'),state:{groups:[{id:'destination'},{id:'source',name:'机械臂',directAgentKind:'deepseek-harness'},{id:'private',name:'private'}],messages:[
    {id:'u',groupId:'source',role:'user',content:'机械臂问题'},
    {id:'a',groupId:'source',role:'agent',content:'长回复'.repeat(3000)+'FINAL_CHECK_47'},
    {id:'secret',groupId:'private',role:'user',content:'PRIVATE_MUST_NOT_LEAK'},
  ]}}
  saveMemorySettings(workspace,{enabled:true,summariesEnabled:false,model:'',excludedGroupIds:['private']})
  return workspace
}
test('search and paginated reads reach the end of a long reply and respect exclusions',async t=>{
  const w=fixture(t),api=createConversationMemoryTools(w,'destination')
  const found=await api.call('veil_search_conversations',{query:'deepseek-harness'})
  const conversation=found.conversations[0].conversation
  let cursor='',all='',roles=[]
  do {const page=await api.call('veil_read_conversation',{conversation,cursor});all+=page.messages.map(m=>m.text).join('');roles.push(...page.messages.map(m=>m.role));cursor=page.nextCursor}while(cursor)
  assert.match(all,/FINAL_CHECK_47/);assert.ok(roles.includes('agent'));assert.ok(roles.includes('user'))
  assert.doesNotMatch(all,/PRIVATE_MUST_NOT_LEAK/)
  await assert.rejects(api.call('veil_read_conversation',{conversation:'private',cursor:''}))
  await assert.rejects(api.call('veil_search_conversations',{query:'x',path:'C:/'}))
})
test('revoked permissions, disabled turns, edits, cancellation and call limits fail closed',async t=>{
  const w=fixture(t),api=createConversationMemoryTools(w,'destination')
  const conversation=(await api.call('veil_search_conversations',{query:'机械臂'})).conversations[0].conversation
  const first=await api.call('veil_read_conversation',{conversation,cursor:''})
  w.state.messages[1].content+='changed'
  await assert.rejects(api.call('veil_read_conversation',{conversation,cursor:first.nextCursor}))
  saveMemorySettings(w,{enabled:false,summariesEnabled:false,model:'',excludedGroupIds:[]})
  await assert.rejects(api.call('veil_read_conversation',{conversation,cursor:''}))
  await assert.rejects(createConversationMemoryTools(w,'destination',{disabled:true}).call('veil_search_conversations',{query:'x'}))
  const signal=AbortSignal.abort()
  await assert.rejects(createConversationMemoryTools(w,'destination',{signal}).call('veil_search_conversations',{query:'x'}))
  const bounded=createConversationMemoryTools(w,'destination')
  for(let i=0;i<10;i++)await assert.rejects(bounded.call('bad',{}))
  await assert.rejects(bounded.call('bad',{}),/READ_LIMIT/)
})

test('recall target restricts tools to the requested Agent even when other sources are shared',async t=>{
  const w=fixture(t)
  w.state.groups.push({id:'other',name:'机械臂 OTHER',directAgentKind:'codex'})
  w.state.messages.push({id:'other-user',groupId:'other',role:'user',content:'机械臂 unrelated'})
  const api=createConversationMemoryTools(w,'destination',{kinds:new Set(['deepseek-harness'])})
  const result=await api.call('veil_search_conversations',{query:'机械臂'})
  assert.equal(result.conversations.length,1)
  assert.equal(result.conversations[0].agent,'deepseek-harness')
  assert.match(api.instructions,/deepseek-harness/)
})

test('all authorized conversations and search overflow are paginated, with honest local coverage',async t=>{
  const w=fixture(t)
  for(let i=0;i<10;i++){
    w.state.groups.push({id:'extra-'+i,name:'机械臂历史'+i,directAgentKind:'deepseek-harness'})
    w.state.messages.push({id:'extra-msg-'+i,groupId:'extra-'+i,role:'agent',content:'机械臂最终记录 '+i})
  }
  const api=createConversationMemoryTools(w,'destination',{kinds:new Set(['deepseek-harness'])})
  const first=await api.call('veil_list_conversations',{cursor:''})
  assert.equal(first.coverage.availableConversations,11)
  assert.equal(first.coverage.externalArchiveComplete,'unverified')
  assert.equal(first.conversations.length,8)
  const second=await api.call('veil_list_conversations',{cursor:first.nextCursor})
  assert.equal(second.conversations.length,3);assert.equal(second.complete,true)
  const resumed=await createConversationMemoryTools(w,'destination',{kinds:new Set(['deepseek-harness'])}).call('veil_list_conversations',{cursor:first.nextCursor})
  assert.equal(resumed.conversations.length,3)
  const read=await api.call('veil_read_conversation',{conversation:second.conversations[0].conversation,cursor:''})
  assert.equal(read.messages[0].sourceAgent,'deepseek-harness')
  const search=await api.call('veil_search_conversations',{query:'机械臂'})
  assert.equal(search.matchingConversations,11)
  assert.equal((await api.call('veil_list_conversations',{cursor:search.nextCursor})).conversations.length,3)
  w.state.groups.find(g=>g.id==='source').name='changed'
  await assert.rejects(api.call('veil_list_conversations',{cursor:first.nextCursor}),/CURSOR_EXPIRED/)
  const empty=await createConversationMemoryTools(w,'destination',{kinds:new Set(['gemini'])}).call('veil_list_conversations',{cursor:''})
  assert.equal(empty.coverage.availableConversations,0)
})
