// Keep durable replies intact while the active attempt streams alongside them.
export function consultationRows(snapshot, groupId, kind) {
  const rows = snapshot.messages.filter(message => message.groupId === groupId)
  const saved = new Set(rows.map(message => message.trace?.agentRunId).filter(Boolean))
  const run = snapshot.runs.find(item => item.groupId === groupId)
  if (!run) return rows
  const attempts = (run.agentRuns || []).filter(agent => agent.kind === kind)
  const live = attempts.filter(agent => !saved.has(agent.agentRunId)).map(agent => ({
    id: `consult-live-${agent.agentRunId}`, groupId, role: 'agent', agentKind: kind,
    content: agent.output || '', provisional: true, liveAgentRun: agent,
    traceRunId: run.runId, createdAt: agent.startedAt,
  }))
  if (!attempts.length && ['preparing', 'running', 'waiting'].includes(run.phase)) live.push({
    id: `consult-preparing-${run.runId}`, groupId, role: 'agent', agentKind: kind,
    content: '', provisional: true, liveAgentRun: { status: 'running', startedAt: run.startedAt, events: [] },
  })
  return [...rows, ...live]
}
