const { redactSecrets } = require('../security/secret-redaction.cjs')
const { runtimeToolOperation, runtimeCommandSummary, runtimeToolResultDetail } = require('./cli/cli-runtime-summaries.cjs')
const publicText = content => (Array.isArray(content) ? content : []).filter(part => part?.type === 'text').map(part => part.text || '').join('\n')
function safe(text, limit = 2000) {
  return redactSecrets(String(text || '').replace(/(--(?:api-key|token|password|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1[redacted]'))
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s"'`<>|,;)}\]]+/g, '[path]')
    .replace(/(?<![\p{L}\p{N}:/])\/+[^\s"'`<>|,;)}\]]+/gu, '[path]').slice(0, limit)
}
function parsed(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  try { const result = JSON.parse(value); return result && typeof result === 'object' && !Array.isArray(result) ? result : {} } catch { return {} }
}
function callLabel(data) {
  const args = parsed(data.arguments)
  const name = String(data.name || 'tool')
  const title = /^(?:bash|pwsh|powershell|shell|execute|exec_command|run_command)$/i.test(name) ? 'command'
    : /^(?:write|edit|apply_patch|write_file|edit_file)$/i.test(name) ? 'write_file'
      : /^(?:read|read_file)$/i.test(name) ? 'read_file' : /search|grep|glob/i.test(name) ? 'search' : name
  const filename = args.file_path || args.path || args.filename || args.file
  const summary = typeof args.description === 'string' && args.description.trim() ? args.description
    : title === 'command' && typeof (args.command || args.cmd) === 'string' ? runtimeCommandSummary(args.command || args.cmd)
      : ['read_file', 'write_file'].includes(title) && typeof filename === 'string' ? filename.split(/[\\/]/).at(-1)
      : runtimeToolOperation({ name, arguments: args })
  return { title: safe(title, 120), summary: safe(summary) }
}

// Only public assistant prose and explicitly supplied summaries are shown.
// Raw reasoning/thinking blocks never become timeline text.
function harnessTimeline(events) {
  const calls = new Map(), lastCall = new Map()
  for (const event of events) if (event.type === 'tool/call') {
    calls.set(event.data?.callId, event.data)
    lastCall.set(event.data?.turn, event.seq)
  }
  const result = []
  for (const event of events) {
    const data = event.data || {}, seq = event.seq
    if (event.type === 'assistant/message') {
      const content = Array.isArray(data.message?.content) ? data.message.content : []
      for (const [index, part] of content.entries()) {
        const summary = part.type === 'reasoning_summary' ? part.text || part.summary
          : part.type === 'reasoning' ? part.summary : ''
        if (typeof summary === 'string' && summary.trim()) result.push({ id: `harness-summary-${seq}-${index}`, seq,
          type: 'reasoning_summary', status: 'completed', summary: safe(summary) })
      }
      const text = publicText(content)
      if (text && seq < lastCall.get(data.turn)) result.push({ id: `harness-commentary-${seq}`, seq,
        type: 'commentary', status: 'completed', summary: safe(text) })
    } else if (event.type === 'tool/call') {
      result.push({ id: `harness-tool-${data.callId}`, seq, type: 'tool_start', status: 'running', ...callLabel(data) })
    } else if (event.type === 'tool/result') {
      const id = data.callId || data.message?.toolCallId
      const call = calls.get(id) || { name: data.meta?.operation || 'tool' }
      const output = publicText(data.message?.content)
      const exit = data.meta?.exitCode ?? data.meta?.exit_code
        ?? (data.message?.isError ? output.match(/^(?:Exit code:\s*|<exit_code>\s*)(-?\d+)/im)?.[1] : undefined)
      const exitCode = (typeof exit === 'number' && Number.isInteger(exit))
        || (typeof exit === 'string' && /^-?\d+$/.test(exit)) ? Number(exit) : undefined
      result.push({ id: `harness-tool-${id}`, seq, type: 'tool_result_summary',
        status: data.message?.isError || (exitCode !== undefined && exitCode !== 0) ? 'failed' : 'completed',
        ...callLabel(call), detail: safe(runtimeToolResultDetail({ output, exitCode }), 4000) })
    }
  }
  return result
}
module.exports = { harnessTimeline }
