export function splitHistoryContext(content) {
  const text = String(content || '')
  const match = text.match(/\n\n<veil-history-context>\n[^\n]*\n(\[[\s\S]*\])\n<\/veil-history-context>$/)
  if (!match) return { text, sources: [] }
  try {
    const sources = JSON.parse(match[1])
    if (!Array.isArray(sources) || !sources.length || sources.length > 24 || text.length > 20000
      || sources.some(source => !source || typeof source.messageId !== 'string'
        || typeof source.title !== 'string' || typeof source.text !== 'string'
        || source.text.length > 1200 || !['user', 'agent'].includes(source.role))) return { text, sources: [] }
    return { text: text.slice(0, match.index), sources }
  } catch { return { text, sources: [] } }
}
