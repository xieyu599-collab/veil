import { t } from './i18n.js'

const TOOL_TYPES = new Set(['tool_start', 'tool_update', 'tool_result_summary'])
export const isToolEvent = event => TOOL_TYPES.has(event.type)
export const isEmptyNarrative = event => ['reasoning_summary', 'commentary', 'plan'].includes(event.type)
  && (!String(event.summary || '').trim() || /^(?:reasoning|thinking|summary|思考|思路摘要)$/i.test(String(event.summary).trim()))
export const isRunningAction = event => ['running', 'in_progress', 'waiting', 'queued', 'preparing', 'streaming'].includes(event.status)
export const isRetryNotice = event => event.type === 'warning' && isRunningAction(event)
  && /(?:reconnect|retrying|retry\b|重连|重试)/i.test(`${event.summary || ''} ${event.title || ''}`)

export function retryActivity(events, status) {
  return workstreamPreview(events, status).find(isRetryNotice)
}
export const hasUnhelpfulActionSummary = event => /\b(?:text \(\d+ chars\)|object \(\d+ fields\)|\d+ items)(?=$|[\s,])/i.test(String(event.summary || ''))

export function actionDescription(event) {
  if (event.title === 'veil_list_conversations') return { kind:'search',text:t('activity.memoryList') }
  if (['veil_search_conversations', 'veil_read_conversation'].includes(event.title)) return {
    kind: event.title === 'veil_search_conversations' ? 'search' : 'read',
    text: t(event.title === 'veil_search_conversations' ? 'activity.memorySearch' : 'activity.memoryRead'),
  }
  const summary = String(event.summary || '').trim()
  const title = String(event.title || '').trim()
  const command = summary.match(/^(?:Bash|execute|shell|[\w.:-]+): (?:operation: )?([\s\S]+)$/)?.[1]
  const operation = command || summary || title
  const generic = !operation || hasUnhelpfulActionSummary(event) || /^(?:command|command_execution|tool|tool_call|process|Bash|read|read_file|search|edit|write_file|error|failed|success|unknown|timeout|interrupted|cancelled|stopped|\[operation hidden\])$/i.test(operation)
  const descriptor = `${title} ${summary}`
  const kind = /(?:-Command\b|\bfrom\s+docx\s+import\b|^\s*(?:python\d?|node)\b)/i.test(operation) ? 'command'
    : /\b(?:read|read_file|get-content|read_file|read file|cat|sed|head|tail)\b/i.test(descriptor) ? 'read'
    : /\b(?:search|rg|grep|glob|find)\b/i.test(descriptor) ? 'search'
      : /\b(?:edit|write_file|write|apply_patch|create_file|mkdir|tee|cp|mv)\b/i.test(descriptor) ? 'edit'
        : /\b(?:Bash|execute|shell|command_execution|command)\b/i.test(descriptor) ? 'command' : 'tool'
  const target = operation.replace(/^(?:path|file|filename|file_path):\s*/, '').replace(/\s+/g, ' ')
  const text = generic ? t(`activity.generic.${kind}`) : (target.length > 160 ? `${target.slice(0, 157)}…` : target)
  return { kind, text }
}

export function hasNoMatches(event) {
  // A standalone rg/grep exit 1 with no output means no matches. Keep the
  // recorded status intact, and never infer this for compound commands.
  const { text } = actionDescription(event)
  return event.status === 'failed' && /^(?:rg|grep)\s/.test(text) && !/[|;&\r\n]/.test(event.summary || '')
    && /^Exit code: 1\s*$/.test(String(event.detail || '').trim())
}

export function actionLabel(event) {
  if (!isToolEvent(event)) return event.summary || event.title || t('activity.generic.tool')
  const { text } = actionDescription(event)
  if (hasNoMatches(event)) return t('activity.noMatches', { action: text })
  const state = isRunningAction(event) ? 'running'
    : ['failed', 'timeout', 'interrupted', 'partial'].includes(event.status) ? 'issue'
      : ['stopped', 'cancelled'].includes(event.status) ? 'stopped' : 'finished'
  const { kind } = actionDescription(event)
  return t(['running', 'finished'].includes(state) ? `activity.${state}.${kind}` : `activity.${state}`, { action: text })
}

const NARRATIVE_TYPES = new Set(['commentary', 'reasoning_summary', 'plan'])
export const hasProgressSegments = events => logicalWorkEvents(events).filter(event => NARRATIVE_TYPES.has(event.type) && !isEmptyNarrative(event)).length >= 2
const TERMINAL_STATUSES = new Set(['completed', 'succeeded', 'settled', 'committed', 'failed', 'stopped', 'timeout', 'interrupted', 'cancelled', 'partial', 'budget-exhausted'])
const ACTION_REQUIRED = /(?:quota|insufficient|credit|balance|billing|authenticat|unauthorized|forbidden|permission|access denied|connect|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|\b(?:401|403|429)\b|额度|余额|预扣费|认证|权限|连接|网络)/i

export function executionEvents(events) {
  return logicalWorkEvents(events).filter(event => {
    if (!isToolEvent(event)) return false
    const action = actionDescription(event)
    return action.kind !== 'tool' || action.text !== t('activity.generic.tool')
  })
}

export function completedExecutionEvents(events) {
  const actions = executionEvents(events).filter(event => !isRunningAction(event))
  const results = actions.filter(event => event.type === 'tool_result_summary')
  return results.length ? results : actions.filter(event => event.type !== 'tool_start')
}

export function workstreamPreview(events, status) {
  const logical = logicalWorkEvents(events)
  if (TERMINAL_STATUSES.has(status)) {
    if (['completed', 'succeeded', 'settled', 'committed', 'stopped', 'cancelled'].includes(status)) return []
    const issue = logical.findLast(event => event.type === 'warning'
      && ACTION_REQUIRED.test(`${event.title || ''} ${event.summary || ''} ${event.detail || ''}`))
      || logical.findLast(event => isToolEvent(event) && ['failed', 'timeout', 'interrupted', 'partial'].includes(event.status) && !hasNoMatches(event))
    return issue ? [{ ...issue, status: ['failed', 'timeout', 'interrupted', 'partial'].includes(issue.status) ? issue.status : 'failed' }] : []
  }
  const narrative = logical.findLast(event => NARRATIVE_TYPES.has(event.type) && event.summary)
  const action = executionEvents(events).findLast(isRunningAction)
  const warning = logical.findLast(event => event.type === 'warning' && !['completed', 'succeeded', 'cancelled', 'stopped'].includes(event.status)
    && ACTION_REQUIRED.test(`${event.title || ''} ${event.summary || ''} ${event.detail || ''}`))
  const warningIndex = logical.indexOf(warning)
  const recovered = warning && logical.slice(warningIndex + 1).some(event => isToolEvent(event) && ['completed', 'succeeded'].includes(event.status))
  return [narrative, action, recovered ? null : warning].filter(Boolean)
}

export function logicalWorkEvents(events) {
  const byToolId = new Map()
  const result = []
  for (const [index, event] of (Array.isArray(events) ? events : []).entries()) {
    if (!isToolEvent(event) || !event.id) {
      result.push({ event, index })
      continue
    }
    const key = `${event.agentRunId || ''}:${event.round ?? ''}:${event.id}`
    const previous = byToolId.get(key)
    if (!previous) {
      const item = { event: { ...event, firstSeq: event.firstSeq || event.seq }, index }
      byToolId.set(key, item)
      result.push(item)
      continue
    }
    const first = previous.event
    const usefulSummary = event.summary
      && !/^(?:error|failed|success|completed|timeout|interrupted|cancelled|stopped)$/i.test(event.summary.trim())
    previous.event = {
      ...first,
      ...event,
      firstSeq: first.firstSeq || first.seq || event.firstSeq || event.seq,
      title: event.title && !/^(?:error|failed|success|unknown)$/i.test(event.title.trim())
        ? event.title : (first.title || event.title),
      summary: usefulSummary ? event.summary : (first.summary || event.summary),
      detail: event.detail || first.detail,
      status: event.status || first.status,
    }
  }
  return result.sort((left, right) => {
    const leftSeq = Number(left.event.firstSeq || left.event.seq)
    const rightSeq = Number(right.event.firstSeq || right.event.seq)
    return Number.isFinite(leftSeq) && Number.isFinite(rightSeq)
      ? leftSeq - rightSeq : left.index - right.index
  }).map(item => item.event)
}

export function operationGroups(events, { compactIssues = false, stages = false } = {}) {
  const result = []
  for (const [index, event] of logicalWorkEvents(events).entries()) {
    const key = String(event.evidenceId || event.id || event.firstSeq || event.seq || index)
    const previous = result.at(-1)
    if (NARRATIVE_TYPES.has(event.type) && event.summary) {
      if (previous?.type === 'narrative') previous.events.push(event)
      else result.push({ type: 'narrative', key, events: [event] })
      continue
    }
    // Optionally fold issue rows into the primary timeline summary. Detailed
    // execution history keeps individual issue rows directly accessible.
    const issue = ['failed', 'timeout', 'interrupted', 'partial'].includes(event.status)
      && !hasNoMatches(event)
    const compact = isToolEvent(event) && (stages || !isRunningAction(event))
      && (['completed', 'succeeded'].includes(event.status) || hasNoMatches(event)
        || (compactIssues && issue))
    const kind = isToolEvent(event) ? actionDescription(event).kind : ''
    if (stages && isToolEvent(event) && previous?.kind === kind && previous.type === 'tools') previous.events.push(event)
    else if (!stages && compact && previous?.type === 'tools') previous.events.push(event)
    else if (stages && isToolEvent(event)) result.push({ type: 'tools', kind, key, events: [event] })
    else result.push({ type: compact ? 'tools' : 'event', key, events: [event] })
  }
  return result
}

export function operationGroupLabel(events) {
  const counts = new Map()
  for (const event of events) {
    const kind = actionDescription(event).kind
    counts.set(kind, (counts.get(kind) || 0) + 1)
  }
  return [...counts].map(([kind, count]) => t(`activity.count.${kind}`, { count })).join(t('activity.join'))
}
