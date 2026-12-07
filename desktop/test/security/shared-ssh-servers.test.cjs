const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream')
const {SharedSshServers,profile,ACTIONS}=require('../../src/servers/shared-ssh-servers.cjs')
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cowork-ssh-'))
 const calls=[]
 const service=new SharedSshServers({storagePath:path.join(root,'servers.json'),home:root,spawnFn:(command,args,options)=>{
  calls.push({command,args,options});const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>child.emit('close',1)
  queueMicrotask(()=>{child.stdout.end('HOST=server\nAPI_TOKEN=private-value\n');child.emit('close',0)})
  return child
 }})
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true})})
 const row={label:'OpenClaw',host:'100.122.248.124',username:'ubuntu',port:22,keyName:'id_ed25519',enabled:true}
 return {root,calls,service,row}
}
test('validates profiles and keeps private key content and executable paths out of public state',t=>{
 const f=fixture(t),rows=f.service.save(f.row)
 assert.equal(rows.length,1)
 for(const change of [{host:'host; whoami'},{username:'-oProxyCommand=bad'},{keyName:'../secret'},{keyName:'id.pub'},{command:'whoami'},{port:0}])assert.throws(()=>profile({...f.row,...change}),/SHARED_SSH_INVALID/)
 assert.equal(JSON.stringify(rows).includes(f.root),false)
 const loaded=new SharedSshServers({storagePath:f.service.storagePath,home:f.root})
 assert.equal(loaded.list()[0].id,rows[0].id)
 assert.equal(fs.readFileSync(f.service.storagePath,'utf8').includes('PRIVATE KEY'),false)
})
test('runs only fixed SSH query recipes with strict host checking and redacts output',async t=>{
 const f=fixture(t),id=f.service.save(f.row)[0].id
 const result=await f.service.query(id,'identity')
 assert.equal(result.ok,true);assert.equal(result.output.includes('private-value'),false)
 assert.equal(f.calls[0].command,'ssh')
 assert.ok(f.calls[0].args.includes('StrictHostKeyChecking=yes'))
 assert.equal(f.calls[0].args.at(-1),ACTIONS.identity)
 assert.equal(f.calls[0].options.windowsHide,true)
 await assert.rejects(f.service.query(id,'restart'),/ACTION_INVALID/)
 await assert.rejects(f.service.query(id,'toString'),/ACTION_INVALID/)
 assert.equal(f.calls.length,1)
})
test('disabled shared resources cannot be queried by models',async t=>{
 const f=fixture(t),saved=f.service.save(f.row)[0]
 const {lastCheck,...configuration}=f.service.list()[0]
 f.service.save({...configuration,enabled:false})
 await assert.rejects(f.service.query(saved.id,'identity',{fromModel:true}),/SHARED_SSH_DISABLED/)
 assert.equal(f.service.context(),'')
})
test('platform queries work in read-only chats, resume native sessions, and hide protocol text',async t=>{
 const f=fixture(t);const id=f.service.save(f.row)[0].id
 const context=f.service.context()
 assert.match(context,/READ-ONLY/);assert.equal(context.includes('id_ed25519'),false)
 let count=0;const events=[]
 const output=await f.service.runWithQueries(async(prompt,options)=>{
  assert.equal(options.sandbox,'read-only')
  if(count++===0){const text=`<co-worker-server-query>{"serverId":"${id}","action":"identity"}</co-worker-server-query>`;for(const delta of ['<co-',text.slice(4)])options.onEvent({type:'answer_delta',delta});return {text,sessionRef:'native-session'}}
  assert.equal(options.sessionRef,'native-session');assert.match(options.sharedServerToolResult,/HOST=server/)
  options.onEvent({type:'answer_delta',delta:'Server is online'});return {text:'Server is online'}
 },'Check server',{sandbox:'read-only',onEvent:e=>events.push(e)})
 assert.equal(output.text,'Server is online')
 assert.equal(events.filter(e=>e.type==='answer_delta').map(e=>e.delta).join(''),'Server is online')
 assert.equal(events.some(e=>e.type==='tool_result_summary'),true)
 assert.equal(f.calls.length,1)
 assert.equal(fs.readFileSync(f.service.auditPath,'utf8').includes('private-value'),false)
})

test('bounds query loops, rejects extra request fields, and respects cancellation',async t=>{
 const f=fixture(t),id=f.service.save(f.row)[0].id
 const query=request=>({text:`<co-worker-server-query>${JSON.stringify(request)}</co-worker-server-query>`})
 await assert.rejects(f.service.runWithQueries(async()=>query({serverId:id,action:'identity',command:'restart'}),'check'),/SHARED_SSH_INVALID/)
 assert.equal(f.calls.length,0)
 const controller=new AbortController();controller.abort()
 await assert.rejects(f.service.runWithQueries(async()=>{throw Error('Must not run')},'check',{signal:controller.signal}),/SHARED_SSH_CANCELLED/)
 await assert.rejects(f.service.runWithQueries(async()=>query({serverId:id,action:'identity'}),'check'),/SHARED_SSH_TOOL_LIMIT/)
 assert.equal(f.calls.length,3)
 const restored=new SharedSshServers({storagePath:f.service.storagePath})
 assert.equal(restored.list()[0].lastCheck.ok,true)
 assert.equal(JSON.stringify(restored.list()[0].lastCheck).includes('HOST='),false)
})
