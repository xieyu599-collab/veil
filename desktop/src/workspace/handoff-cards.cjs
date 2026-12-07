const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function fileFor(workspace) {
  return path.join(path.dirname(workspace.storagePath), 'veil-private', 'handoff-cards.json')
}

function listCards(workspace) {
  try {
    return JSON.parse(fs.readFileSync(fileFor(workspace), 'utf8'))
      .filter(card => workspace.state.groups.some(group => group.id === card.groupId))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function saveCard(workspace, input) {
  const { groupId, revision, title, entries } = input || {}
  if (!workspace.state.groups.some(g => g.id === groupId)
    || typeof title !== 'string' || !title.trim() || title.length > 100
    || !Array.isArray(entries) || !entries.length || entries.length > 3) throw Error('INVALID_HANDOFF')
  const cards = listCards(workspace)
  const previous = cards.find(c => c.groupId === groupId)
  if ((previous?.revision || 0) !== revision) throw Error('STALE_HANDOFF')
  const kinds = new Set()
  const cleaned = entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('INVALID_HANDOFF')
    const { kind, text, sourceId } = entry
    if (!['decision', 'verified', 'next'].includes(kind) || kinds.has(kind)
      || typeof text !== 'string' || !text.trim() || text.length > 2000
      || typeof sourceId !== 'string' || (sourceId && !workspace.state.messages.some(
        m => m.id === sourceId && m.groupId === groupId
          && ['user', 'agent'].includes(m.role) && typeof m.content === 'string'
          && m.content.trim()))) throw Error('INVALID_HANDOFF')
    kinds.add(kind)
    return { kind, text: text.trim(), sourceId }
  })
  const card = { groupId, revision: revision + 1, title: title.trim(), entries: cleaned }
  const file = fileFor(workspace)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temp, JSON.stringify([card, ...cards.filter(c => c !== previous)]), { mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
  return card
}

module.exports = { listCards, saveCard }
