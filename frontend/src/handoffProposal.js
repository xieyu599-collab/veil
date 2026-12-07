// Only accept references to messages that still exist in the source conversation.
export function readHandoffProposal(message, sources) {
  if (message?.role !== 'agent' || typeof message.content !== 'string') return null
  const block = message.content.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  let proposal
  try { proposal = JSON.parse(block ? block[1] : message.content) } catch { return null }
  if (proposal?.type !== 'veil-handoff' || !Array.isArray(proposal.entries)
    || !proposal.entries.length || proposal.entries.length > 3) return null
  const seen = new Set()
  const rows = []
  for (const entry of proposal.entries) {
    if (!entry || !['decision', 'verified', 'next'].includes(entry.kind) || seen.has(entry.kind)
      || typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 2000
      || !sources.some(m => m.id === entry.sourceId && m.groupId === message.groupId && m.id !== message.id)) return null
    seen.add(entry.kind)
    rows.push({ kind: entry.kind, text: entry.text.trim(), sourceId: entry.sourceId })
  }
  return rows
}
