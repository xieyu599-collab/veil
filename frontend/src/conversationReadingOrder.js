import { messageTraceStatus } from './conversationTimelineModel.js'

const LIVE_STATUSES = new Set(['queued', 'pending', 'running', 'in_progress', 'preparing', 'streaming', 'waiting'])

// A reading projection only: concurrent Agent runs and their retained events
// remain untouched. Later replies in a run are revealed when the preceding
// visible reply finishes, even if a later Agent has already finished first.
export function sequentialTimelineMessages(messages) {
  const blockedRuns = new Set()
  return messages.filter(message => {
    if (!message.agentKind || !['agent', 'system'].includes(message.role)) return true
    const runId = message.traceRunId || message.liveAgentRun?.runId || message.trace?.runId
    if (!runId) return true
    const key = `${message.groupId || ''}\u0000${runId}`
    if (blockedRuns.has(key)) return false
    const status = messageTraceStatus(message)
    if (LIVE_STATUSES.has(status) || (message.provisional && !status)) blockedRuns.add(key)
    return true
  })
}
