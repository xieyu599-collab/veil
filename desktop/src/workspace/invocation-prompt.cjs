const { stagedAgentInputPrompt } = require('../agents/agent-input-staging.cjs')
const { directPromptFor } = require('./local-workspace-context.cjs')
const { cleanText } = require('./local-workspace-inputs.cjs')
const { permissionModeFor } = require('../agents/conversation-permissions.mjs')

const RESPONSE_SCOPE_INSTRUCTION = [
  'Final response scope:',
  'Answer only the current user task stated above.',
  'Use earlier messages only as supporting evidence when they help answer that current task.',
  'Do not separately mention, summarize, continue, or complete any previous user task.',
  'Do not append an answer to an older task after the current-task conclusion.',
].join('\n')

// Builds the prompt one Agent receives for one turn.
//  - frozen / isolated invocations send exactly the approved prompt.
//  - direct chats lead with the user's request; a resumed native session
//    already holds the conversation, a new or rebuilt one gets the history.
//  - group turns use the V4 prompt when the orchestrator supplied one, else
//    the workspace prompt for the current mode.
// Staged attachments and harness recovery instructions are appended to both.
function assembleInvocationPrompt({
  group, kind, mode, threadRootId, context, activeRun, isolated, frozen,
  v4Prompt, promptMode, afterKind, packed, session, stagedInputs, promptFor, agentLabel,
}) {
  // Frozen and isolated prompts are fixed text. Staged attachments are the
  // only thing added to a frozen one, so the Agent can open the user's files.
  if (isolated || frozen) {
    const permissionNote = !isolated && context.permissionMode === 'workspace-write'
      && permissionModeFor(group, kind) === 'full-access'
      ? 'Invocation permission: the user explicitly enabled full access. Native tools may access user-requested destinations outside the workspace, overriding workspace-only permission wording above. Perform only the current user task. This does not grant administrator rights.' : ''
    return [v4Prompt, permissionNote, stagedAgentInputPrompt(stagedInputs)].filter(Boolean).join('\n\n')
  }
  const runtimeInstruction = cleanText(context.runtimeInstruction, 3000)
  const regenerationInstruction = cleanText(context.regenerationInstruction, 3000)
  const additions = [
    context.permissionMode === 'workspace-write' && permissionModeFor(group, kind) === 'full-access'
      ? 'Invocation permission: the user enabled full access, including user-requested paths outside the workspace. This does not grant administrator rights. Perform only the current user task.' : '',
    'For multi-step work, use public progress updates when supported: briefly explain the next objective before a group of tools, report concrete findings before changing direction, and identify blockers. Preserve the requested final output format. Do not invent progress, percentages, or reveal private reasoning; a single long-running tool may have no new findings to report.',
    'Match tool use to the current question. For conceptual explanations that can be answered from the conversation and stable knowledge, answer directly. Inspect files or research only when the requested answer depends on project evidence or current external facts; keep that inspection focused on relevant inputs rather than scanning the entire workspace. Do not carry out an earlier task merely because its context is available.',
    stagedAgentInputPrompt(stagedInputs),
    runtimeInstruction ? `Harness recovery task:\n${runtimeInstruction}` : '',
    regenerationInstruction ? `Fresh response instruction:\n${regenerationInstruction}` : '',
  ]
  if (group.conversationType === 'direct') {
    return [
      directPromptFor({
        group,
        label: agentLabel(kind),
        packed,
        skillHints: context.skillHints || [],
        knowledgeBaseHints: context.knowledgeBaseHints || [],
        includeHistory: session.rotated || !session.ref,
      }),
      ...additions,
    ].filter(Boolean).join('\n\n')
  }
  return [
    context.v4 === true && v4Prompt
      ? v4Prompt
      : promptFor(
        group, kind, context.completionPolicy === 'typed' ? 'manual' : mode,
        threadRootId, context.skillHints || [],
        context.knowledgeBaseHints || [], afterKind, packed, promptMode,
        activeRun?.unlimitedRounds === true,
      ),
    ...additions,
    RESPONSE_SCOPE_INSTRUCTION,
  ].filter(Boolean).join('\n')
}

module.exports = { assembleInvocationPrompt }
