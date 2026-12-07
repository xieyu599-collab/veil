const fs = require('node:fs')
const path = require('node:path')
const { ACP_KINDS, MODEL_ID, SUPPORTED_KINDS } = require('./native-model-catalog.cjs')
const CUSTOM_MODEL_KINDS = new Set(['codex', 'claude'])

class AgentModelService {
  constructor({ storagePath, discover, groupExists, legacyDefault = () => '', onSaved = async () => {}, sessionCatalog = async () => null }) {
    Object.assign(this, { storagePath, discover, groupExists, legacyDefault, onSaved, sessionCatalog })
    this.preferences = {}; this.cache = new Map(); this.pending = new Map(); this.tasks = new Map()
    try {
      if (fs.statSync(storagePath).size < 1024 * 1024) {
        const saved = JSON.parse(fs.readFileSync(storagePath, 'utf8'))
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) this.preferences = saved
      }
    } catch { /* optional nonsecret preferences */ }
  }
  hermesMode(groupId = '', preferences = this.preferences) {
    return (preferences[this.key({ kind: 'hermes-mode', groupId })]
      || preferences[this.key({ kind: 'hermes-mode' })])?.mode === 'local' ? 'local' : 'online'
  }
  validate(input, saving = false) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['kind', 'source', 'groupId', ...(!saving ? ['refresh'] : []), ...(saving ? ['modelId', 'effort', 'inherit', 'custom', 'mode'] : [])].includes(key))
        || typeof input.kind !== 'string' || input.kind.length > 80
        || (input.groupId != null && (typeof input.groupId !== 'string' || input.groupId.length > 120 || (input.groupId && !this.groupExists(input.groupId))))
        || (input.source != null && input.source !== '' && !(input.kind === 'codex' && ['account', 'relay'].includes(input.source))
          && !(input.kind === 'hermes' && ['online', 'local'].includes(input.source)))
        || (input.mode != null && (input.kind !== 'hermes' || !['online', 'local'].includes(input.mode)))) throw new Error('LOCAL_MODEL_REQUEST_INVALID')
    return { kind: input.kind, source: input.kind === 'codex' ? input.source || 'account'
      : input.kind === 'hermes' ? input.mode || input.source || this.hermesMode(input.groupId) : '', groupId: input.groupId || '' }
  }
  // Preserve the original online keys and native sessions.
  key({ kind, source = '', groupId = '' }) { return JSON.stringify([groupId, kind, kind === 'hermes' && source === 'online' ? '' : source]) }
  choice(query, preferences = this.preferences) {
    const local = preferences[this.key(query)]
    const global = preferences[this.key({ ...query, groupId: '' })]
    const selected = (local?.inherit ? global : local) || global || { modelId: this.legacyDefault(query.kind), effort: '' }
    return { modelId: MODEL_ID.test(selected.modelId || '') ? selected.modelId : '',
      effort: /^[a-z]{1,12}$/.test(selected.effort || '') ? selected.effort : '', inherited: Boolean(query.groupId) && (!local || local.inherit === true),
      ...(selected.custom === true && CUSTOM_MODEL_KINDS.has(query.kind) ? { custom: true } : {}) }
  }
  async catalogFor(query, refresh = false) {
    // A linked native session owns its catalog and current selection. Never
    // substitute the CLI profile's catalog when its local host is unavailable.
    const session = await this.sessionCatalog(query, refresh)
    return session || this.catalog(query, refresh)
  }
  async catalog(query, refresh = false) {
    const key = this.key({ ...query, groupId: '' })
    const cached = this.cache.get(key)
    if (this.pending.has(key)) return this.pending.get(key)
    if (!refresh && cached && Date.now() - cached.at < (cached.error || cached.warning ? 15000 : 300000)) return cached
    if (!SUPPORTED_KINDS.has(query.kind)) return { supported: false, models: [], error: '' }
    const pending = Promise.resolve().then(() => this.discover(query)).then(result => {
      const value = { ...result, at: Date.now(), error: '' }; this.cache.set(key, value); return value
    }).catch(() => {
      const value = { supported: true, models: cached?.models || [], at: Date.now(), error: 'unavailable' }
      this.cache.set(key, value); return value
    }).finally(() => this.pending.delete(key))
    this.pending.set(key, pending); return pending
  }
  async get(input) {
    const query = this.validate(input)
    if (input.refresh != null && typeof input.refresh !== 'boolean') throw new Error('LOCAL_MODEL_REQUEST_INVALID')
    const catalog = await this.catalogFor(query, input.refresh === true)
    const local = this.preferences[this.key(query)]
    const nativeFollow = catalog.nativeSession === true && (!local || (!local.inherit && !local.modelId))
    const selected = nativeFollow ? { modelId: catalog.nativeModel || '', effort: catalog.nativeEffort || '', inherited: false, nativeFollow: true } : this.choice(query)
    return { ...catalog, ...selected, kind: query.kind, source: query.source,
      ...(query.kind === 'hermes' && query.source === 'local'
        ? { runtimeStatus: catalog.runtimeStates?.[selected.modelId || catalog.nativeModel] || catalog.runtimeStatus || 'idle' } : {}) }
  }
  async set(input) {
    const query = this.validate(input, true)
    if (input.mode != null) {
      if (Object.keys(input).some(key => !['kind', 'groupId', 'mode'].includes(key))) throw new Error('LOCAL_MODEL_REQUEST_INVALID')
      const next = { ...this.preferences, [this.key({ kind: 'hermes-mode', groupId: query.groupId })]: { mode: input.mode } }
      this.persist(next)
      await this.onSaved(query, this.choice(query))
      return this.get({ kind: 'hermes', groupId: query.groupId })
    }
    if (typeof input.modelId !== 'string' || (input.modelId && !MODEL_ID.test(input.modelId))
        || typeof input.effort !== 'string' || (input.inherit != null && typeof input.inherit !== 'boolean')
        || (input.custom != null && (typeof input.custom !== 'boolean' || input.custom && !CUSTOM_MODEL_KINDS.has(query.kind)))) throw new Error('LOCAL_MODEL_REQUEST_INVALID')
    const catalog = await this.catalogFor(query)
    const model = catalog.models.find(item => item.id === input.modelId)
    if (!catalog.supported || (input.modelId && !input.custom && (!model || catalog.error))
        || (input.custom && (!input.modelId || input.effort)) || (input.effort && !model?.efforts.includes(input.effort))) throw new Error('LOCAL_MODEL_UNAVAILABLE')
    const key = this.key(query)
    const next = { ...this.preferences }
    if (input.inherit === true && query.groupId && catalog.nativeSession) next[key] = { inherit: true }
    else if (input.inherit === true && query.groupId) delete next[key]
    else next[key] = { modelId: input.modelId, effort: input.effort, ...(input.custom ? { custom: true } : {}) }
    this.persist(next)
    await this.onSaved(query, this.choice(query))
    return this.get(query)
  }
  persist(next) {
    fs.mkdirSync(path.dirname(this.storagePath), { recursive: true })
    const temp = this.storagePath + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 }); fs.renameSync(temp, this.storagePath)
    this.preferences = next
  }
  // Snapshot every Agent/source together, so later auto-discussion rounds and
  // quota fallbacks use the choices captured when this task first started.
  capture(groupId, taskId) {
    const snapshot = () => {
      const value = structuredClone(this.preferences)
      const key = this.key({ kind: 'workbuddy' })
      if (!value[key]) value[key] = { modelId: this.legacyDefault('workbuddy'), effort: '' }
      return value
    }
    if (!taskId) return snapshot()
    const key = JSON.stringify([groupId || '', taskId])
    if (!this.tasks.has(key)) {
      this.tasks.set(key, snapshot())
      if (this.tasks.size > 500) this.tasks.delete(this.tasks.keys().next().value)
    }
    return this.tasks.get(key)
  }
  async resolve(query, preferences) {
    if (query.kind === 'hermes') query = { ...query, source: query.source || this.hermesMode(query.groupId, preferences) }
    const session = await this.sessionCatalog(query, false)
    const local = (preferences || this.preferences)[this.key(query)]
    if (session?.error) throw new Error('LOCAL_MODEL_UNAVAILABLE')
    // Existing native chats keep their own model until the user explicitly
    // overrides it or opts into co-worker's global default.
    if (session?.nativeSession && (!local || (!local.inherit && !local.modelId))) {
      return { model: '', reasoningEffort: '', modelDefault: '' }
    }
    const selected = this.choice(query, preferences)
    if (selected.custom && selected.modelId) return { model: selected.modelId, reasoningEffort: '', modelDefault: '' }
    if (!selected.modelId) {
      const catalog = session || (ACP_KINDS.has(query.kind) || ['codex', 'claude'].includes(query.kind) ? await this.catalog(query) : null)
      const modelDefault = catalog?.nativeModel || catalog?.models.find(item => item.default)?.id
        || (query.kind === 'claude' ? catalog?.models.find(item => item.id === 'default')?.id : '') || ''
      const defaultModel = catalog?.models.find(item => item.id === modelDefault)
      return { model: '', reasoningEffort: catalog?.nativeEffort || defaultModel?.defaultEffort || '', modelDefault }
    }
    const catalog = session || await this.catalog(query)
    const model = catalog.models.find(item => item.id === selected.modelId)
    if (catalog.error || !model || (selected.effort && !model.efforts.includes(selected.effort))) throw new Error('LOCAL_MODEL_UNAVAILABLE')
    return { model: selected.modelId, reasoningEffort: selected.effort || (query.kind === 'codex'
      ? (model.efforts.includes(catalog.nativeEffort) ? catalog.nativeEffort : model.defaultEffort || '') : ''),
      modelDefault: catalog.models.find(item => item.default)?.id || '',
      ...(query.kind === 'workbuddy' ? { workBuddyNativeModel: model.modelSource === 'native' } : {}) }
  }
}

module.exports = { AgentModelService }
