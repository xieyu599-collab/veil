const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createInvocationTiming } = require('../../src/workspace/invocation-timing.cjs')
test('timings distinguish queue, real first activity/text and completed tools without additive inference claims',()=>{
  let now=1000
  const events=[], timing=createInvocationTiming({queuedAt:100,documentPrepMs:200,now:()=>now,emit:e=>events.push(e)})
  now=1200;timing.activity();timing.activity()
  now=1300;timing.event({type:'tool_start',id:'cmd'})
  now=1800;timing.event({type:'tool_result_summary',id:'cmd'})
  now=2000;timing.event({type:'answer_delta',delta:'Hello'})
  now=2400;timing.finish()
  assert.deepEqual(events.map(e=>[e.title,e.summary]),[['timing_queue','900'],['timing_document','200'],['timing_activity','200'],['timing_tools','500'],['timing_output','1000'],['timing_execution','1400']])
})
