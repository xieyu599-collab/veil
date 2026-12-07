const test=require('node:test'),assert=require('node:assert/strict')
const {createSnapshotTransport}=require('../../src/shell/workspace-snapshot-transport.cjs')
test('snapshots transfer only changed messages and retain revisions, edits and deletions',async t=>{
 const received=[];const transport=createSnapshotTransport(value=>received.push(value));t.after(()=>transport.close())
 const message={id:'m',content:'original',trace:{events:[{detail:'large old detail'}]}}
 const send=(revision,messages)=>transport.push({snapshotRevision:revision,messages,groups:[]})
 const until=async count=>{for(let i=0;i<200&&received.length<count;i++)await new Promise(r=>setTimeout(r,5));assert.equal(received.length,count)}
 send(1,[message,{id:'deleted',content:'old'}]);await until(1)
 message.trace.events[0].detail='modified in place'
 send(2,[message]);await until(2)
 assert.equal(received[1].messages.length,1)
 assert.equal(received[1].messages[0].trace.events[0].detail,'modified in place')
 assert.deepEqual(received[1].removedMessages,['deleted'])
 send(3,[message]);await until(3)
 assert.equal(received[2].messages.length,0)
 assert.deepEqual(received[2].messageOrder,['m'])
})
