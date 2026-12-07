// Observed host-side durations; these do not measure model inference time.
function createInvocationTiming({ queuedAt, documentPrepMs = 0, emit, now = Date.now }) {
  const started = now(), seen = new Set(), tools = new Map()
  let toolMs = 0
  const measurements = {}
  function record(name, ms) {
    if (!Number.isFinite(ms) || ms < 0) return
    measurements[name] = Math.round(ms)
    emit({ id: `timing-${name}`, title: `timing_${name}`, type: 'status', status: 'completed', summary: String(Math.round(ms)) })
  }
  function once(name) { if (!seen.has(name)) { seen.add(name); record(name, now() - started) } }
  if (Number.isFinite(queuedAt)) record('queue', Math.max(0, started - queuedAt))
  if (documentPrepMs > 0) record('document', documentPrepMs)
  return {
    activity() { once('activity') },
    event(event) {
      once('activity')
      if (event.type === 'answer_delta' && event.delta) once('output')
      const id = event.id || event.toolCallId
      if (id && event.type === 'tool_start' && !tools.has(id)) tools.set(id, now())
      if (id && event.type === 'tool_result_summary' && tools.has(id)) {
        toolMs += now() - tools.get(id); tools.delete(id); record('tools', toolMs)
      }
    },
    finish() { record('execution', now() - started) },
    snapshot() { return { ...measurements } },
  }
}
module.exports = { createInvocationTiming }
