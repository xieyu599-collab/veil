const ACTIVE_STATUSES = new Set(['running', 'streaming', 'waiting', 'in_progress'])

// Categories change at meaningful milestones, never with the length of a token stream.
export function replySpacePriority(messages = [], agent) {
  if (String(agent?.output || '').trim() || messages.some(message => message.role === 'agent' && String(message.content || '').trim())) return 3
  const events = agent?.events || messages.at(-1)?.liveAgentRun?.events || messages.at(-1)?.trace?.steps || messages.at(-1)?.trace?.events || []
  if (events.some(event => ['commentary', 'plan'].includes(event.type) && event.summary)) return 3
  const status = agent?.status || messages.at(-1)?.trace?.status
  return ACTIVE_STATUSES.has(status) ? 2 : 1
}

export function automaticReplySplits(priorities) {
  const weights = priorities.map(value => Math.max(1, Number(value) || 1))
  const left = Math.max(weights[0] || 1, weights.length === 4 ? weights[2] : 1)
  const right = Math.max(weights[1] || 1, weights.length === 4 ? weights[3] : 1)
  const top = Math.max(weights[0] || 1, weights[1] || 1)
  const bottom = Math.max(weights[2] || 1, weights[3] || 1)
  return { x: left / (left + right), y: weights.length > 2 ? top / (top + bottom) : 0.5 }
}

export function boundedReplySplit(value, size, gap, minimum) {
  const available = Math.max(0, size - gap)
  const lower = available > 0 ? Math.min(0.5, minimum / available) : 0.25
  const ratio = Number.isFinite(value) ? value : 0.5
  return Math.max(lower, Math.min(1 - lower, ratio))
}
