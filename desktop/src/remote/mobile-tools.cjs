const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }) }
const fields = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k))
const validId = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v)
const metadata = a => ({ id: a.id, name: a.name, mimeType: a.mimeType, size: a.size })
const LIMIT = 8 * 1024 * 1024, CHUNK = 128 * 1024, MAX_CHUNK = 1024 * 1024, TTL = 15 * 60 * 1000

// All paths and native configuration remain in Electron's main process. Cloud
// and renderer callers receive scoped IDs and explicit, non-secret DTOs only.
class MobileTools {
  constructor(service, { getAttachmentStore, attachmentSupport, getModels, nativeImage, decodeImage, boundModelSource = () => '' } = {}) {
    Object.assign(this, { service, getAttachmentStore, attachmentSupport, getModels, nativeImage, decodeImage, boundModelSource })
    this.previews = new Map()
    this.previewJobs = new Map()
    this.uploads = new Map(); service.data.attachments ||= []
  }
  store() { const store = this.getAttachmentStore?.(); if (!store) fail(409, 'attachments-unavailable'); return store }
  group(device, groupId) { return this.service.scope(this.service.authorizeById(device.id), groupId) }
  kinds(group) { return group.conversationType === 'direct' ? [group.directAgentKind] : group.agentKinds }
  capabilities(device, groupId) {
    const group = this.group(device, groupId)
    return { maxAttachments: 4, maxBytes: LIMIT, members: this.kinds(group).map(kind => {
      const support = this.attachmentSupport?.(kind) || {}
      return { kind, image: Boolean(this.getAttachmentStore && (support.image || support.file)),
        file: Boolean(this.getAttachmentStore && support.file), models: Boolean(this.getModels) }
    }) }
  }
  modelQuery(device, input, saving = false) {
    if (!fields(input, ['groupId', 'kind', 'source', ...(saving ? ['modelId', 'effort', 'inherit'] : ['refresh'])])) fail(400, 'invalid-model-settings')
    const group = this.group(device, input.groupId)
    if (!this.kinds(group).includes(input.kind) || (input.source && !(input.kind === 'codex' && ['account', 'relay'].includes(input.source))
      && !(input.kind === 'hermes' && ['online', 'local'].includes(input.source)))) fail(400, 'invalid-model-settings')
    if (saving && (typeof input.modelId !== 'string' || input.modelId.length > 160 || typeof input.effort !== 'string'
      || input.effort.length > 12 || typeof input.inherit !== 'boolean')) fail(400, 'invalid-model-settings')
    if (!saving && input.refresh !== undefined && typeof input.refresh !== 'boolean') fail(400, 'invalid-model-settings')
    if (!this.getModels?.()) fail(409, 'models-unavailable')
    const source = input.kind === 'codex' ? this.boundModelSource(input.groupId) : ''
    if (source && saving && input.source && input.source !== source) fail(400, 'invalid-model-settings')
    return source ? { ...input, source } : input
  }
  async models(device, input, saving = false) {
    const query = this.modelQuery(device, input, saving)
    if (saving) {
      const ws = this.service.workspace(), run = ws.preparingRuns?.get(input.groupId) || ws.activeRuns?.get(input.groupId)
      if (run) {
        if (!run.runId) fail(409, 'conversation-preparing')
        this.getModels().capture(input.groupId, run.runId)
      }
    }
    let value
    try { value = await this.getModels()[saving ? 'set' : 'get'](query) }
    catch { fail(409, saving ? 'model-save-failed' : 'models-unavailable') }
    this.group(device, input.groupId)
    return { kind: value.kind, source: value.source, supported: value.supported === true, error: value.error || '',
      modelId: value.modelId || '', effort: value.effort || '', inherited: value.inherited === true,
      nativeFollow: value.nativeFollow === true, nativeSession: value.nativeSession === true,
      nativeModel: value.nativeModel || '', nativeEffort: value.nativeEffort || '',
      models: (value.models || []).map(m => ({ id: m.id, name: String(m.name || m.id),
        efforts: Array.isArray(m.efforts) ? m.efforts : [], default: m.default === true })) }
  }
  referenced(groupId, attachmentId) {
    return this.service.workspace().state.messages.some(m => m.groupId === groupId && m.attachments?.some(a => a.id === attachmentId))
  }
  sweep() {
    const now = this.service.now()
    for (const [key, upload] of this.uploads) if (now - upload.at > TTL) this.uploads.delete(key)
    const kept = []
    for (const a of this.service.data.attachments) {
      if (now - a.at <= 24 * 60 * 60 * 1000) kept.push(a)
      else if (!this.referenced(a.groupId, a.id)) { try { this.store().discard([a.id]) } catch { /* cleanup is best effort */ } }
    }
    this.service.data.attachments = kept
  }
  begin(device, input) {
    if (!fields(input, ['groupId', 'uploadId', 'name', 'mimeType', 'size']) || !validId(input.uploadId)
      || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 240 || /[\\/\0]/.test(input.name)
      || typeof input.mimeType !== 'string' || input.mimeType.length > 150
      || !Number.isSafeInteger(input.size) || input.size <= 0 || input.size > LIMIT) fail(400, 'invalid-upload')
    this.group(device, input.groupId); this.store(); this.sweep()
    const saved = this.service.data.attachments.find(a => a.deviceId === device.id && a.uploadId === input.uploadId)
    const same = u => u.groupId === input.groupId && (u.declaredName || u.name) === input.name && u.mimeType === input.mimeType && u.size === input.size
    if (saved) {
      if (!same(saved)) fail(409, 'upload-conflict')
      try { this.store().resolve([saved.id]) } catch { fail(410, 'upload-expired') }
      return { uploadId: input.uploadId, received: input.size, chunkSize: CHUNK, maxChunkSize: MAX_CHUNK, attachment: metadata(saved) }
    }
    let upload = this.uploads.get(input.uploadId)
    if (upload && (upload.deviceId !== device.id || !same(upload))) fail(409, 'upload-conflict')
    if (!upload) {
      const values = [...this.uploads.values()]
      if (values.length >= 16 || values.filter(u => u.deviceId === device.id).length >= 4
        || values.reduce((n, u) => n + u.size, 0) + input.size > 32 * 1024 * 1024) fail(429, 'upload-limit')
      upload = { ...input, deviceId: device.id, at: this.service.now(), received: 0, bytes: Buffer.alloc(input.size) }
      this.uploads.set(input.uploadId, upload)
    }
    upload.at = this.service.now()
    return { uploadId: input.uploadId, received: upload.received, chunkSize: CHUNK, maxChunkSize: MAX_CHUNK }
  }
  upload(device, uploadId, groupId) {
    this.group(device, groupId)
    const upload = this.uploads.get(uploadId)
    if (!upload || upload.deviceId !== device.id || upload.groupId !== groupId || this.service.now() - upload.at > TTL) fail(410, 'upload-expired')
    upload.at = this.service.now(); return upload
  }
  chunk(device, uploadId, groupId, offset, bytes) {
    const upload = this.upload(device, uploadId, groupId)
    if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.length || bytes.length > MAX_CHUNK || offset + bytes.length > upload.size) fail(400, 'invalid-chunk')
    if (offset < upload.received) {
      if (offset + bytes.length > upload.received || !upload.bytes.subarray(offset, offset + bytes.length).equals(bytes)) fail(409, 'upload-conflict')
    } else {
      if (offset !== upload.received) fail(409, 'upload-offset')
      bytes.copy(upload.bytes, offset); upload.received += bytes.length
    }
    return { received: upload.received }
  }
  finish(device, input) {
    if (!fields(input, ['groupId', 'uploadId']) || !validId(input.uploadId)) fail(400, 'invalid-upload')
    this.group(device, input.groupId)
    const saved = this.service.data.attachments.find(a => a.uploadId === input.uploadId && a.groupId === input.groupId && a.deviceId === device.id)
    if (saved) { try { this.store().resolve([saved.id]) } catch { fail(410, 'upload-expired') }; return metadata(saved) }
    const upload = this.upload(device, input.uploadId, input.groupId)
    if (upload.received !== upload.size) fail(409, 'upload-incomplete')
    if (this.service.data.attachments.length >= 2000) fail(507, 'attachment-store-full')
    let a
    try {
      if (['image/png', 'image/jpeg'].includes(upload.mimeType)) inspectImageDimensions(upload.bytes)
      a = this.store().importBuffer({ bytes: upload.bytes, name: upload.name, mimeType: upload.mimeType })
    }
    catch { fail(400, 'attachment-type-invalid') }
    const record = { ...metadata(a), uploadId: input.uploadId, deviceId: device.id, groupId: input.groupId, at: this.service.now() }
    // Keep the original declared name/type for exact retry comparison.
    record.declaredName = upload.name
    this.service.data.attachments.push(record)
    try { this.service.save() } catch { this.service.data.attachments.pop(); this.store().discard([a.id]); fail(503, 'attachment-save-failed') }
    this.uploads.delete(input.uploadId)
    return metadata(a)
  }
  abort(device, input) {
    if (!fields(input, ['groupId', 'uploadId']) || !validId(input.uploadId)) fail(400, 'invalid-upload')
    this.group(device, input.groupId)
    const upload = this.uploads.get(input.uploadId)
    if (upload?.deviceId === device.id && upload.groupId === input.groupId) this.uploads.delete(input.uploadId)
    return { ok: true }
  }
  resolve(device, groupId, refs, targets) {
    this.group(device, groupId)
    if (!Array.isArray(refs) || refs.length > 4 || !refs.every(validId) || new Set(refs).size !== refs.length) fail(400, 'invalid-attachments')
    if (refs.some(id => !this.service.data.attachments.some(a => a.id === id && a.groupId === groupId && a.deviceId === device.id))) fail(403, 'attachment-denied')
    let values
    try { values = this.store().resolve(refs) } catch { fail(410, 'upload-expired') }
    for (const kind of targets) for (const a of values) {
      const support = this.attachmentSupport?.(kind) || {}
      if (!(support.file || a.mimeType.startsWith('image/') && support.image)) fail(409, 'attachment-unsupported')
    }
    return refs
  }
  readBytes(device, groupId, attachmentId) {
    this.group(device, groupId)
    if (!validId(attachmentId) || !this.referenced(groupId, attachmentId)) fail(403, 'attachment-denied')
    let value
    try { value = this.store().readWithMetadata(attachmentId) } catch { fail(404, 'attachment-unavailable') }
    if (value.bytes.length > LIMIT) fail(413, 'attachment-too-large')
    return value
  }
  read(device, groupId, attachmentId) {
    const value = this.readBytes(device, groupId, attachmentId)
    return { ...metadata(value.metadata), mediaType: value.metadata.mimeType, data: value.bytes.toString('base64') }
  }
  async preview(device, groupId, attachmentId) {
    // Authorize and check the live reference even for a cached thumbnail.
    const value = this.readBytes(device, groupId, attachmentId)
    if (!/^image\/(png|jpeg|webp|gif)$/.test(value.metadata.mimeType)) fail(415, 'attachment-type-invalid')
    if (this.previews.has(attachmentId)) return this.previews.get(attachmentId)
    const key = JSON.stringify([device.id, groupId, attachmentId])
    if (this.previewJobs.has(key)) return this.previewJobs.get(key)
    const job = (async () => {
      const preview = await require('./mobile-image.cjs').thumbnail(value, this.nativeImage, this.decodeImage)
      // Decoding may yield; revocation/removal during it cannot publish a result.
      this.group(device, groupId)
      if (!this.referenced(groupId, attachmentId)) fail(403, 'attachment-denied')
      this.previews.set(attachmentId, preview)
      while (this.previews.size > 24 || [...this.previews.values()].reduce((sum, item) => sum + item.bytes.length, 0) > 8 * 1024 * 1024) this.previews.delete(this.previews.keys().next().value)
      return preview
    })()
    this.previewJobs.set(key, job)
    try { return await job } finally { this.previewJobs.delete(key) }
  }
}
module.exports = { MobileTools, metadata }
const { inspectImageDimensions } = require('../attachments/image-dimensions.cjs')
