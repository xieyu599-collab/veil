const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const background=require('../../src/workspace/history-background.cjs')
const {saveMemorySettings}=require('../../src/workspace/personal-memory.cjs')
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'veil-history-background-'))
 const w={storagePath:path.join(root,'state.json'),state:{groups:[{id:'source',name:'机械臂',directAgentKind:'deepseek-harness'},{id:'target'}],messages:[{id:'u',groupId:'source',role:'user',content:'机械臂 ESP32 连接问题。'},{id:'a',groupId:'source',role:'agent',content:'检查线缆。'}]}}
 saveMemorySettings(w,{enabled:true,summariesEnabled:false,model:'',excludedGroupIds:[]})
 t.after(async()=>{await background.close(w);fs.rmSync(root,{recursive:true,force:true})})
 return w
}
test('background recall matches current data and handles edits, deletes and disabled sends',async t=>{
 const w=fixture(t),q={groupId:'target',text:'我和 DeepSeek 聊了什么？'}
 assert.match((await background.attach(w,q)).text,/检查线缆/)
 w.state.messages[1].content='改用另一条 USB 线缆。'
 assert.match((await background.attach(w,q)).text,/另一条 USB/)
 w.state.messages=[]
 assert.deepEqual(await background.attach(w,q),q)
 assert.deepEqual(await background.attach(w,{...q,historyContext:false}),q)
})
test('in-flight revoked sharing fails closed and background tools keep read scopes',async t=>{
 const w=fixture(t),pending=background.attach(w,{groupId:'target',text:'我和 DeepSeek 聊了什么？'})
 saveMemorySettings(w,{enabled:false,summariesEnabled:false,model:'',excludedGroupIds:[]})
 await assert.rejects(pending,/SOURCE_CHANGED/)
 saveMemorySettings(w,{enabled:true,summariesEnabled:false,model:'',excludedGroupIds:[]})
 const api=background.tools(w,'target')
 const found=await api.call('veil_search_conversations',{query:'机械臂'})
 const page=await api.call('veil_read_conversation',{conversation:found.conversations[0].conversation,cursor:''})
 assert.match(page.messages.map(m=>m.text).join(''),/检查线缆/)
})
