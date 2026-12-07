const test=require('node:test'),assert=require('node:assert/strict')
const {harnessTimeline}=require('../../src/agents/harness-timeline.cjs')
const events=[
 {seq:1,type:'assistant/message',data:{turn:1,message:{content:[{type:'reasoning',text:'PRIVATE_THINKING'}, {type:'reasoning_summary',text:'Public summary'}, {type:'text',text:'I will check the file.'}]}}},
 {seq:2,type:'tool/call',data:{turn:1,callId:'call-1',name:'powershell',arguments:JSON.stringify({description:'Check the file',command:'Get-Content sample.txt',api_key:'PRIVATE_KEY_VALUE'})}},
 {seq:3,type:'tool/result',data:{turn:1,message:{toolCallId:'call-1',isError:false,content:[{type:'text',text:'API_KEY=private-output-value\nNo file found'}]},meta:{exitCode:1}}},
 {seq:4,type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'The file is missing.'}]}}},
]
test('native timeline preserves public progress, real tool status and summaries without raw reasoning or credentials',()=>{
 const rows=harnessTimeline(events)
 assert.deepEqual(rows.map(r=>r.type),['reasoning_summary','commentary','tool_start','tool_result_summary'])
 assert.equal(rows[2].id,rows[3].id)
 assert.equal(rows[2].summary,'Check the file')
 assert.equal(rows[2].title,'command')
 assert.equal(rows[3].status,'failed')
 assert.match(rows[3].detail,/Exit code: 1/)
 assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_THINKING|PRIVATE_KEY_VALUE|private-output-value/)
 assert.equal(rows.some(r=>r.summary==='The file is missing.'),false)
})
test('reasoning without a public summary is omitted and command secrets and executable paths are masked',()=>{
 const rows=harnessTimeline([
  {seq:1,type:'assistant/message',data:{message:{content:[{type:'reasoning',text:'PRIVATE'}]}}},
  {seq:2,type:'tool/call',data:{callId:'c',name:'bash',arguments:JSON.stringify({command:'curl --api-key hidden-key https://example.com'})}},
  {seq:3,type:'tool/result',data:{message:{toolCallId:'c',content:[{type:'text',text:'C:\\private\\binary.exe'}]}}},
 ])
 assert.equal(rows.length,2)
 assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|hidden-key|binary.exe/)
 assert.equal(rows[1].status,'completed')
})
