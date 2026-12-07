const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')
const invalid = () => Error('CONVERSATION_FOLDER_INVALID')
const folderId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
const validName = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 60 && !/[\u0000-\u001f\u007f]/u.test(value)
const validKind = value => typeof value === 'string' && value.length > 0 && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value)

class ConversationFolders {
  constructor(getWorkspace) { this.workspace = getWorkspace }
  read() {
    const workspace = this.workspace()
    if (!workspace?.storagePath) throw Error('LOCAL_WORKSPACE_UNAVAILABLE')
    const filename = path.join(path.dirname(workspace.storagePath), 'veil-private', 'conversation-folders.json')
    let state = { version: 1, folders: [], assignments: {} }
    try {
      if (fs.statSync(filename).size > 1024 * 1024) throw invalid()
      state = JSON.parse(fs.readFileSync(filename, 'utf8'))
      if (state?.version !== 1 || !Array.isArray(state.folders) || state.folders.length > 2000
          || !state.assignments || typeof state.assignments !== 'object' || Array.isArray(state.assignments)
          || Object.keys(state.assignments).length > 10000
          || state.folders.some(f => !f || !folderId(f.id) || !validKind(f.agentKind) || !validName(f.name) || typeof f.collapsed !== 'boolean')
          || new Set(state.folders.map(f => f.id)).size !== state.folders.length
          || Object.values(state.assignments).some(id => !folderId(id))) throw invalid()
    } catch (error) {
      if (error.code !== 'ENOENT') throw Error('CONVERSATION_FOLDER_READ_FAILED')
    }
    const groups = new Map(workspace.state.groups.map(g => [g.id, g]))
    const folders = new Map(state.folders.map(f => [f.id, f]))
    state.assignments = Object.fromEntries(Object.entries(state.assignments).filter(([groupId, id]) => {
      const group = groups.get(groupId), folder = folders.get(id)
      return group?.conversationType === 'direct' && folder && group.directAgentKind === folder.agentKind
    }))
    return { workspace, filename, state }
  }
  get() { return this.read().state }
  write(record) {
    const json = JSON.stringify(record.state)
    if (Buffer.byteLength(json) > 1024 * 1024 || Object.keys(record.state.assignments).length > 10000) throw invalid()
    atomicWritePrivateFile(record.filename, json)
    record.workspace.emitChanged()
    return record.state
  }
  save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['id', 'agentKind', 'name', 'collapsed'].includes(key))) throw invalid()
    const record = this.read(), { state, workspace } = record
    let folder
    if (input.id !== undefined) {
      folder = state.folders.find(f => f.id === input.id)
      if (!folder || (input.agentKind !== undefined && input.agentKind !== folder.agentKind)) throw invalid()
    } else {
      if (!validKind(input.agentKind) || !validName(input.name)
          || !(workspace.state.groups.some(g => g.directAgentKind === input.agentKind)
            || workspace.snapshot().agents.some(a => a.kind === input.agentKind))
          || state.folders.length >= 2000 || state.folders.filter(f => f.agentKind === input.agentKind).length >= 100) throw invalid()
      folder = { id: randomUUID(), agentKind: input.agentKind, name: input.name.trim(), collapsed: false }
      state.folders.push(folder)
    }
    if (input.name !== undefined) {
      if (!validName(input.name)) throw invalid()
      folder.name = input.name.trim()
    }
    if (input.collapsed !== undefined) {
      if (typeof input.collapsed !== 'boolean') throw invalid()
      folder.collapsed = input.collapsed
    }
    if (state.folders.some(f => f.id !== folder.id && f.agentKind === folder.agentKind && f.name.toLowerCase() === folder.name.toLowerCase())) {
      throw Error('CONVERSATION_FOLDER_DUPLICATE')
    }
    return this.write(record)
  }
  remove(id) {
    const record = this.read()
    if (!folderId(id) || !record.state.folders.some(f => f.id === id)) throw invalid()
    record.state.folders = record.state.folders.filter(f => f.id !== id)
    record.state.assignments = Object.fromEntries(Object.entries(record.state.assignments).filter(([, value]) => value !== id))
    return this.write(record)
  }
  move(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['groupId', 'folderId'].includes(key))) throw invalid()
    const record = this.read(), group = record.workspace.state.groups.find(g => g.id === input.groupId)
    if (group?.conversationType !== 'direct') throw invalid()
    if (input.folderId === null) delete record.state.assignments[group.id]
    else {
      const folder = record.state.folders.find(f => f.id === input.folderId)
      if (!folder || folder.agentKind !== group.directAgentKind) throw invalid()
      Object.defineProperty(record.state.assignments, group.id, { value: folder.id, enumerable: true, configurable: true, writable: true })
    }
    return this.write(record)
  }
}
module.exports = { ConversationFolders }
