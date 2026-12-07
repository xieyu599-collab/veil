const SESSION_ID = /^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const MAX_REPORT_LENGTH = 2 * 1024 * 1024

function validTurn(value) {
  return value && typeof value.sessionId === 'string' && SESSION_ID.test(value.sessionId)
    && Number.isSafeInteger(value.turn) && value.turn >= 0
}

// An explicit export, never a history/rendering rewrite. Only remove a single,
// identifiable Markdown envelope when its contents form a complete document.
// Preserve every byte inside it, including CRLF, tabs and code-block fences.
function markdownReport(text) {
  if (typeof text !== 'string' || text.length > MAX_REPORT_LENGTH) return null
  const lines = []
  for (const line of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (!line[0]) continue
    if (lines.length >= 20000) return null
    lines.push(line)
  }
  const openings = lines.map((line, index) => ({ line, index,
    fence: line[0].replace(/[\r\n]+$/, '').match(/^ {0,3}(`{3,}|~{3,})(?:markdown|md)[ \t]*$/i) }))
    .filter(row => row.fence)
  if (openings.length !== 1) return null
  const opening = openings[0], marker = opening.fence[1]
  let end = -1
  for (let i = opening.index + 1; i < lines.length; i++) {
    const fence = lines[i][0].replace(/[\r\n]+$/, '').match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
    if (fence && fence[1][0] === marker[0] && fence[1].length >= marker.length) end = i
  }
  if (end < 0) return null
  let codeFence = null, hasHeading = false
  for (let i = opening.index + 1; i < end; i++) {
    const line = lines[i][0].replace(/[\r\n]+$/, '')
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (codeFence) {
      if (fence && fence[1][0] === codeFence[0] && fence[1].length >= codeFence.length && !fence[2].trim()) codeFence = null
    } else if (fence) {
      if (fence[1][0] === '`' && fence[2].includes('`')) return null
      codeFence = fence[1]
    } else if (/^ {0,3}#{1,6}[ \t]+\S/.test(line)) hasHeading = true
  }
  // An ambiguous/incomplete envelope must never silently lose part of a report.
  if (codeFence || !hasHeading) return null
  return text.slice(opening.line.index + opening.line[0].length, lines[end].index)
}

module.exports = { markdownReport, validTurn, MAX_REPORT_LENGTH }
