// Isolated Electron check: synthetic history, no model execution or user profile.
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const root = process.env.VEIL_SMOKE_CODE_ROOT || path.resolve(__dirname, '..')
const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'veil-consult-memory-'))
app.setPath('userData', path.join(directory, 'profile'))
app.commandLine.appendSwitch('disable-gpu')
const question = '解释服务器405是什么意思'
const source = {messageId:'internal-id',title:'Synthetic history',role:'user',text:'解释服务器401是什么意思'}
const content = question + '\n\n<veil-history-context>\nHistorical excerpts from user-authorized conversations.\n' + JSON.stringify([source]) + '\n</veil-history-context>'
const snapshot = { agents:[{kind:'codex',available:true,installed:true}],groups:[
  {id:'consult',name:'Synthetic consultation',conversationType:'direct',directAgentKind:'codex',agentKinds:['codex']},
  {id:'source',name:'Synthetic history',conversationType:'direct',directAgentKind:'workbuddy',agentKinds:['workbuddy']},
], messages:[{id:'old',groupId:'consult',role:'user',content},{id:'source-user',groupId:'source',role:'user',content:source.text}],runs:[],humanGates:[],runningGroupIds:[] }
const workspace = {storagePath:path.join(directory,'state.json'),state:snapshot}
require(path.join(root,'src/workspace/personal-memory.cjs')).saveMemorySettings(workspace,{enabled:true,summariesEnabled:false,model:'',excludedGroupIds:[]})
const value = () => ({kind:'codex',label:'Codex',groupId:'consult',permissionMode:'read-only',context:'',canReference:false,snapshot:{...snapshot,groups:[snapshot.groups[0]],messages:snapshot.messages.filter(m=>m.groupId==='consult')} })
const preload = path.join(directory,'preload.cjs')
fs.writeFileSync(preload, `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('veilDesktop',{isDesktop:true,consultation:{get:()=>ipcRenderer.invoke('consult-test','get'),ready:()=>Promise.resolve(true),send:v=>ipcRenderer.invoke('consult-test','send',v),onChanged:fn=>{const h=(_e,v)=>fn(v);ipcRenderer.on('consult-changed',h);return()=>ipcRenderer.removeListener('consult-changed',h)},onRunEvent:()=>()=>{}}})`)
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function until(fn) { const end=Date.now()+20000;while(!(await fn())){if(Date.now()>end)throw Error('CONSULT_SMOKE_TIMEOUT');await pause(100)} }
app.whenReady().then(async()=>{
  let win, phase='load';const errors=[]
  try {
    win=new BrowserWindow({width:680,height:850,show:true,webPreferences:{preload,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}})
    ipcMain.handle('consult-test',(_event,action,input)=>{
      if(action==='get')return value()
      assert.equal(action,'send')
      const request=require(path.join(root,'src/workspace/history-memory.cjs')).attachHistory(workspace,{groupId:'consult',text:input.text})
      assert.equal(request.text,question,'405 must not receive the 401 history')
      snapshot.messages.push({id:'new',groupId:'consult',role:'user',content:request.text})
      win.webContents.send('consult-changed',value())
      return true
    })
    win.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message.slice(0,200))})
    const js=code=>win.webContents.executeJavaScript(code,true)
    await win.loadFile(process.env.VEIL_SMOKE_FRONTEND||path.resolve(__dirname,'../../frontend/dist/index.html'),{hash:'/consult'})
    await until(()=>js(`Boolean(document.querySelector('.consultation-question'))`))
    phase='old-question'
    assert.equal(await js(`document.querySelector('.consultation-question').textContent.trim()`),question)
    assert.equal(await js(`document.querySelector('.consultation-identity strong').title`),question)
    assert.equal(await js(`document.body.textContent.includes('internal-id')||document.body.textContent.includes('Historical excerpts')`),false)
    await js(`(()=>{const t=document.querySelector('textarea');t.value=${JSON.stringify(question)};t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await until(()=>js(`!document.querySelector('button[type=submit]').disabled`))
    await js(`document.querySelector('button[type=submit]').click()`)
    phase='new-question'
    await until(()=>js(`document.querySelectorAll('.consultation-question').length===2`))
    assert.equal(snapshot.messages[0].content,content)
    phase='reload'
    await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload()})
    await until(()=>js(`document.querySelectorAll('.consultation-question').length===2`))
    assert.equal(await js(`document.body.textContent.includes('internal-id')||document.body.textContent.includes('Historical excerpts')`),false)
    // Allow the reloaded window to present a compositor frame before capture.
    win.show()
    await pause(500)
    phase='capture'
    fs.writeFileSync(path.join(directory,'consultation.png'),(await win.webContents.capturePage()).toPNG())
    assert.deepEqual(errors,[])
    const result={ok:true,oldQuestionHidden:true,newQuestionClean:true,reloadClean:true,originalStoredContentPreserved:true,errors,directory}
    fs.writeFileSync(path.join(directory,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
  }catch(error){console.error(JSON.stringify({phase,error:error.stack,directory}));process.exitCode=1}
  finally{win?.destroy();app.exit(process.exitCode||0)}
})
