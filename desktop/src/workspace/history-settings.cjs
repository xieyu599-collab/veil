const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const fileFor = workspace => path.join(path.dirname(workspace.storagePath), 'veil-private', 'history-settings.json')
function read(workspace) {
  try {
    const records = JSON.parse(fs.readFileSync(fileFor(workspace), 'utf8'))
    if (!Array.isArray(records) || records.some(record => !record || typeof record.groupId !== 'string'
      || typeof record.enabled !== 'boolean' || !Array.isArray(record.groupIds)
      || record.groupIds.some(id => typeof id !== 'string'))) throw Error('HISTORY_SETTINGS_INVALID')
    return records
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw Error('HISTORY_SETTINGS_INVALID')
  }
}
function getHistorySettings(workspace, groupId) {
  if (!workspace.state.groups.some(group => group.id === groupId)) throw Error('HISTORY_SCOPE_INVALID')
  const record = read(workspace).find(record => record.groupId === groupId)
  const global = require('./personal-memory.cjs').readMemorySettings(workspace)
  return { groupId, enabled: record?.enabled === true,
    ...(global.enabled ? { globalEnabled: true, globalExcluded: global.excludedGroupIds.includes(groupId) } : {}),
    groupIds: (record?.groupIds || []).filter(id => workspace.state.groups.some(group => group.id === id)) }
}
function saveHistorySettings(workspace, input) {
  if (!input || typeof input.enabled !== 'boolean' || !Array.isArray(input.groupIds)
    || input.groupIds.length > 100 || (input.enabled && !input.groupIds.length)
    || new Set(input.groupIds).size !== input.groupIds.length
    || !workspace.state.groups.some(group => group.id === input.groupId)
    || input.groupIds.some(id => typeof id !== 'string' || !workspace.state.groups.some(group => group.id === id))) {
    throw Error('HISTORY_SCOPE_INVALID')
  }
  const records = read(workspace).filter(record => record.groupId !== input.groupId)
  const record = { groupId: input.groupId, enabled: input.enabled, groupIds: [...input.groupIds] }
  const file = fileFor(workspace)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temporary, JSON.stringify([...records, record]), { mode: 0o600 })
    fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary, { force: true }) }
  return record
}
module.exports = { getHistorySettings, saveHistorySettings }
