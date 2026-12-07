const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { registerDesktopIpc } = require('../../src/shell/main-ipc.cjs')
function setup(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'co-worker-permissions-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const group={id:'g',conversationType:'direct',directAgentKind:'codex',allowWrite:false}
 const artifactId='artifact-'+'a'.repeat(64)
 const state={groups:[group],messages:[{groupId:'g',role:'agent',trace:{context:{outcomeRefs:{artifactIds:[artifactId]}}}}]}
 const updates=[], handlers=new Map()
 const workspace={state,getGroup:()=>group,isGroupBusy:()=>false,snapshot:()=>state,updateGroup:(id,input)=>updates.push(input),createGroup:input=>updates.push(input)}
 let answer=1, saveCanceled=false, saveCalls=0
 const artifact={artifactId,name:'project.zip',type:'document',contentRef:{size:4,mediaType:'application/zip'},producedBy:{agentKind:'codex'}}
 registerDesktopIpc({ registerTrustedHandle:(k,v)=>handlers.set(k,v),getWorkspace:()=>workspace,
  getMainWindow:()=>null,app:{getLocale:()=> 'en',getPath:()=>dir},
  dialog:{showMessageBox:async()=>({response:answer}),showSaveDialog:async()=>{saveCalls++;return {canceled:saveCanceled,filePath:path.join(dir,'export.zip')}}},
  getOutcomeStore:()=>({getArtifactMetadata:()=>artifact,contentBlobStore:{read:()=>Buffer.from('ZIP!')}}),
 })
 return {handlers,group,workspace,artifactId,updates,dir,accept:()=>{answer=0},cancelSave:()=>{saveCanceled=true},saveCalls:()=>saveCalls}
}
test('full access requires native confirmation and is rejected for groups and active runs',async t=>{
 const f=setup(t),update=f.handlers.get('local-workspace:update-group')
 await update('g',{allowWrite:true,codexFullAccess:true});assert.equal(f.updates.length,0)
 f.accept();await update('g',{allowWrite:true,codexFullAccess:true});assert.equal(f.updates.length,1)
 f.group.conversationType='group'
 await assert.rejects(update('g',{allowWrite:true,codexFullAccess:true}),/LOCAL_PERMISSION_INVALID/)
 f.group.conversationType='direct';f.workspace.isGroupBusy=()=>true
 await assert.rejects(update('g',{allowWrite:true,codexFullAccess:true}),/LOCAL_GROUP_RUNNING/)
})
test('member full access requires confirmation and rejects unsupported native connections',async t=>{
 const f=setup(t),update=f.handlers.get('local-workspace:update-group')
 Object.assign(f.group,{conversationType:'group',agentKinds:['codex','claude','deepseek-harness']})
 const settings={allowWrite:true,agentPermissionModes:{codex:'full-access',claude:'full-access','deepseek-harness':'workspace-write'}}
 await update('g',settings);assert.equal(f.updates.length,0)
 f.accept();await update('g',settings);assert.equal(f.updates.length,1)
 await assert.rejects(update('g',{allowWrite:true,agentPermissionModes:{'deepseek-harness':'full-access'}}),/LOCAL_PERMISSION_INVALID/)
})
test('artifact Save as exports only a referenced immutable blob and supports cancellation',async t=>{
 const f=setup(t),get=f.handlers.get('local-workspace:get')
 const input={kind:'artifact-workbench',operation:'export',groupId:'g',artifactId:f.artifactId}
 await assert.rejects(get({...input,artifactId:'artifact-'+'b'.repeat(64)}),/LOCAL_ARTIFACT_NOT_FOUND/)
 await assert.rejects(get({...input,filePath:'C:/untrusted'}),/LOCAL_ARTIFACT_REQUEST_INVALID/)
 assert.equal(f.saveCalls(),0)
 assert.deepEqual(await get(input),{saved:true});assert.equal(fs.readFileSync(path.join(f.dir,'export.zip'),'utf8'),'ZIP!')
 f.cancelSave();assert.deepEqual(await get(input),{saved:false})
})
