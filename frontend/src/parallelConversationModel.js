import { traceRound } from './conversationTimelineModel.js'
import { messageTargetKinds } from './messageContext.js'

const unique = values => [...new Set(values.filter(Boolean))]
const traceFor = message => message.liveAgentRun || message.trace || {}
const runFor = message => String(message.traceRunId || traceFor(message).runId || '')

// Keep the existing selected response versions; this is a reading projection only.
export function parallelConversationTopics(messages, group, activeRun) {
  const topics = messages.filter(message => message.role === 'user' && !message.threadRootId)
    .map(question => ({ id: question.id, question, rounds: [], notices: [] }))
  const byId = new Map(topics.map(topic => [topic.id, topic]))
  const unassigned = []
  let precedingId = ''
  function roundFor(topic, runId, number) {
    let round = topic.rounds.find(item => item.runId === runId && item.number === number)
    if (!round) {
      round = { id: `${runId || topic.id}:${number}`, runId, number, messages: [], agents: [] }
      topic.rounds.push(round)
    }
    return round
  }
  for (const message of messages) {
    if (byId.has(message.id)) { precedingId = message.id; continue }
    const topic = byId.get(message.threadRootId || precedingId)
    if (!topic) { unassigned.push(message); continue }
    if (!message.agentKind) { topic.notices.push(message); continue }
    roundFor(topic, runFor(message), traceRound(traceFor(message))).messages.push(message)
  }
  const liveTopic = byId.get(activeRun?.threadRootId || (activeRun ? topics.at(-1)?.id : ''))
  if (liveTopic) {
    for (const agent of activeRun.agentRuns || []) {
      roundFor(liveTopic, activeRun.runId || '', traceRound(agent)).agents.push(agent)
    }
    const currentRound = Number(activeRun.currentRound)
    if (currentRound > 0) roundFor(liveTopic, activeRun.runId || '', currentRound)
    else if (!liveTopic.rounds.length) roundFor(liveTopic, activeRun.runId || '', 0)
  }
  for (const topic of topics) {
    if (!topic.rounds.length) roundFor(topic, '', 0)
    const liveTargets = topic === liveTopic ? activeRun.targetKinds || [] : []
    const explicitTargets = messageTargetKinds(topic.question)
    const replyKinds = topic.rounds.flatMap(round => round.messages.map(message => message.agentKind))
    const targets = explicitTargets.length ? explicitTargets : liveTargets.length ? liveTargets : replyKinds.length ? replyKinds : group?.agentKinds || []
    for (const round of topic.rounds) {
      round.kinds = unique([...targets, ...round.messages.map(message => message.agentKind), ...round.agents.map(agent => agent.kind)])
    }
    // Numeric ordering within each execution; execution order follows the stored timeline.
    const runOrder = unique(topic.rounds.map(round => round.runId || topic.id))
    topic.rounds.sort((a, b) => runOrder.indexOf(a.runId || topic.id) - runOrder.indexOf(b.runId || topic.id) || a.number - b.number)
  }
  return { topics, unassigned }
}

export function replyModelLabel(message) {
  const trace = traceFor(message || {})
  const model = trace.model || trace.modelId
  // A current preference is not evidence of the model that generated an old reply.
  return typeof model === 'string' ? model : ''
}

// Keep association metadata in topics, but read every turn in a stable model lane.
export function continuousConversationLanes(messages, group, activeRun) {
  const { topics, unassigned } = parallelConversationTopics(messages, group, activeRun)
  const liveTopic = activeRun && topics.find(topic => topic.id === (activeRun.threadRootId || topics.at(-1)?.id))
  const topicKinds = topic => unique([...topic.rounds.flatMap(round => round.kinds), ...(topic === liveTopic ? activeRun.targetKinds || [] : [])])
  const kinds = unique(topics.flatMap(topicKinds))
  const liveRounds = liveTopic?.rounds.filter(round => round.runId === activeRun.runId) || []
  const liveRound = liveRounds.find(round => round.number === Number(activeRun?.currentRound)) || liveRounds.at(-1)
  const lanes = new Map(kinds.map(kind => [kind, { messages: [], agent: null, waiting: false }]))
  for (const topic of topics) {
    for (const kind of topicKinds(topic)) {
      const lane = lanes.get(kind)
      lane.messages.push(topic.question, ...topic.rounds.flatMap(round => round.messages.filter(message => message.agentKind === kind)))
    }
  }
  const liveKinds = liveRound ? unique([
    ...(activeRun.targetKinds?.length ? activeRun.targetKinds : liveRound.kinds),
    ...liveRound.agents.map(agent => agent.kind), ...liveRound.messages.map(message => message.agentKind),
  ]) : []
  for (const kind of liveKinds) {
    const lane = lanes.get(kind)
    lane.waiting = true
    lane.agent = liveRound.agents.filter(agent => agent.kind === kind).at(-1) || null
    lane.currentMessage = liveRound.messages.filter(message => message.agentKind === kind).at(-1) || null
  }
  const notices = [...unassigned, ...topics.flatMap(topic => topic.notices)]
    .filter(message => message.system?.key !== 'system.autoRouteIgnored')
  return { kinds, lanes, notices }
}
