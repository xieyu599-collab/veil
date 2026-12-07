const {test}=require('node:test')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const cp=require('node:child_process')
function fixture(t,missing='ruamel',outside=false){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hermes-repair-'))
 const previous=process.env.HERMES_HOME;process.env.HERMES_HOME=home
 t.after(()=>{if(previous===undefined)delete process.env.HERMES_HOME;else process.env.HERMES_HOME=previous;fs.rmSync(home,{recursive:true,force:true})})
 fs.mkdirSync(path.join(home,'bin'));fs.mkdirSync(path.join(home,'hermes-agent'))
 const python=outside?process.execPath:path.join(home,'python.exe')
 if(!outside)fs.writeFileSync(python,'fixture')
 fs.writeFileSync(path.join(home,'bin/hermes.exe'),`#!${python} -I\n`)
 fs.writeFileSync(path.join(home,'hermes-agent/pyproject.toml'),`"ruamel.yaml==0.18.16; python_version >= '3.14'"`)
 let installed=false;const calls=[]
 const original=cp.execFile
 cp.execFile=(file,args,options,callback)=>{
  calls.push({file,args,options})
  if(args.includes('install')){installed=true;callback(null,{stdout:'',stderr:''});return}
  if(!installed){const error=new Error('missing');error.stderr=`ModuleNotFoundError: No module named '${missing}'`;callback(error);return}
  callback(null,{stdout:'help',stderr:''})
 }
 const modulePath=require.resolve('../../src/agents/hermes-startup-repair.cjs');delete require.cache[modulePath]
 const repair=require(modulePath);cp.execFile=original
 return {repair,calls,python}
}
test('repairs only a verified pin in the launcher environment, rechecks and runs once per startup',{skip:process.platform!=='win32'},async t=>{
 const f=fixture(t);assert.equal((await f.repair.repairHermesAtStartup()).status,'repaired')
 const install=f.calls.find(c=>c.args.includes('install'));assert.equal(install.file,f.python)
 assert.ok(install.args.includes('ruamel.yaml==0.18.16'));assert.equal(install.options.windowsHide,true)
 const count=f.calls.length;await f.repair.repairHermesAtStartup();assert.equal(f.calls.length,count)
 assert.ok(f.calls.some(c=>c.args.includes('--check')))
})
test('does not install arbitrary modules or alter a Python outside Hermes',{skip:process.platform!=='win32'},async t=>{
 for(const [missing,outside] of [['untrusted_module',false],['ruamel',true]]){
  const f=fixture(t,missing,outside);assert.equal((await f.repair.repairHermesAtStartup()).status,'unresolved')
  assert.equal(f.calls.some(c=>c.args.includes('install')),false)
 }
})
