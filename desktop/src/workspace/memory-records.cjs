const { createHash } = require('node:crypto')
const { canonicalJson } = require('../collaboration/context-pack-records.cjs')
const { redactSecrets } = require('../security/secret-redaction.cjs')

const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
const MAX_RECORD_BYTES = 1024 * 1024
const RECORD_KEYS = ['schema', 'version', 'kind', 'id', 'source', 'conversationTitle', 'role', 'agent',
  'occurredAt', 'content', 'contentHash', 'transformations']
const SOURCE_KEYS = ['application', 'instanceId', 'conversationId', 'messageId']
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/
const HASH = /^[a-f0-9]{64}$/
const hash = text => createHash('sha256').update(text).digest('hex')
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const recordId = source => 'message-' + hash(canonicalJson(source))
function normalizeTimestamp(value) {
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    || !Number.isFinite(Date.parse(value))) return null
  const date = value.slice(0, 10)
  if (new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) return null
  return new Date(value).toISOString()
}

function validateRecord(record) {
  if (!exactKeys(record, RECORD_KEYS) || record.schema !== 'veil-memory' || record.version !== 1 || record.kind !== 'message'
    || !exactKeys(record.source, SOURCE_KEYS) || SOURCE_KEYS.some(key => typeof record.source[key] !== 'string' || !ID.test(record.source[key]))
    || record.id !== recordId(record.source) || !['user', 'assistant'].includes(record.role)
    || typeof record.conversationTitle !== 'string' || record.conversationTitle.length > 1000
    || !(record.agent === null || (typeof record.agent === 'string' && ID.test(record.agent)))
    || !(record.occurredAt === null || (typeof record.occurredAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.occurredAt)
      && Number.isFinite(Date.parse(record.occurredAt))
      && new Date(record.occurredAt).toISOString() === record.occurredAt))
    || typeof record.content !== 'string' || !record.content.trim()
    || !HASH.test(record.contentHash) || record.contentHash !== hash(record.content)
    || !Array.isArray(record.transformations) || record.transformations.some(value => !['secrets-redacted', 'history-attachment-omitted'].includes(value))
    || new Set(record.transformations).size !== record.transformations.length
    || Buffer.byteLength(JSON.stringify(record)) > MAX_RECORD_BYTES) throw Error('MEMORY_RECORD_INVALID')
  if (!record.content.isWellFormed() || !record.conversationTitle.isWellFormed()) throw Error('MEMORY_RECORD_INVALID')
  if (redactSecrets(record.content) !== record.content || redactSecrets(record.conversationTitle) !== record.conversationTitle) {
    throw Error('MEMORY_REDACTION_REQUIRED')
  }
  return record
}

function workspaceToRecords(state, { instanceId, groupIds }) {
  if (typeof instanceId !== 'string' || !ID.test(instanceId) || !Array.isArray(state?.groups) || !Array.isArray(state.messages)
    || !Array.isArray(groupIds) || !groupIds.length || new Set(groupIds).size !== groupIds.length
    || groupIds.some(id => !state.groups.some(group => group.id === id))) throw Error('MEMORY_EXPORT_SCOPE_INVALID')
  const groups = new Map(state.groups.filter(group => groupIds.includes(group.id)).map(group => [group.id, group]))
  const records = []
  for (const message of state.messages) {
    if (!groups.has(message.groupId) || !['user', 'agent'].includes(message.role) || typeof message.content !== 'string') continue
    const original = message.content.replace(/\n\n<veil-history-context>\n[\s\S]*\n<\/veil-history-context>$/, '')
    const content = redactSecrets(original)
    if (!content.trim()) continue
    const source = { application: 'veil', instanceId, conversationId: message.groupId, messageId: message.id }
    const title = String(groups.get(message.groupId).name || message.groupId)
    const transformations = []
    if (original !== message.content) transformations.push('history-attachment-omitted')
    if (original !== content || title !== redactSecrets(title)) transformations.push('secrets-redacted')
    const timestamp = normalizeTimestamp(message.createdAt)
    records.push(validateRecord({
      schema: 'veil-memory', version: 1, kind: 'message', id: recordId(source), source,
      conversationTitle: redactSecrets(title), role: message.role === 'agent' ? 'assistant' : 'user',
      agent: message.role === 'agent' ? message.agentKind || null : null,
      occurredAt: timestamp, content, contentHash: hash(content), transformations,
    }))
  }
  return decodeRecords(encodeRecords(records))
}

function encodeRecords(records) {
  if (!Array.isArray(records)) throw Error('MEMORY_RECORD_INVALID')
  const output = records.map(record => canonicalJson(validateRecord(record))).join('\n') + (records.length ? '\n' : '')
  if (Buffer.byteLength(output) > MAX_ARCHIVE_BYTES) throw Error('MEMORY_ARCHIVE_TOO_LARGE')
  return output
}

function decodeRecords(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_ARCHIVE_BYTES) throw Error('MEMORY_ARCHIVE_TOO_LARGE')
  const records = new Map()
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (Buffer.byteLength(line) > MAX_RECORD_BYTES) throw Error('MEMORY_RECORD_INVALID')
    let record
    try { record = JSON.parse(line) } catch { throw Error('MEMORY_RECORD_INVALID') }
    validateRecord(record)
    const previous = records.get(record.id)
    if (previous && canonicalJson(previous) !== canonicalJson(record)) throw Error('MEMORY_RECORD_CONFLICT')
    records.set(record.id, record)
  }
  return [...records.values()]
}

function recordsToMarkdown(records) {
  const validated = decodeRecords(encodeRecords(records))
  return '# 对话档案 / Conversation archive\n\n' + validated.map(record => {
    const longest = (record.content.match(/`+/g) || []).reduce((maximum, value) => Math.max(maximum, value.length), 2)
    const fence = '`'.repeat(longest + 1)
    return [
      '## ' + record.conversationTitle.replace(/[\r\n]/g, ' ').replace(/([\\`*_{}\[\]()<>!#|])/g, '\\$1'),
      '', '- id: ' + record.id, '- source: ' + canonicalJson(record.source),
      '- role: ' + record.role, '- occurredAt: ' + (record.occurredAt || 'unknown'),
      '- contentHash: ' + record.contentHash, '- transformations: ' + JSON.stringify(record.transformations),
      '', fence + 'text', record.content, fence, '',
    ].join('\n')
  }).join('\n')
}

module.exports = { MAX_ARCHIVE_BYTES, workspaceToRecords, encodeRecords, decodeRecords, recordsToMarkdown }
