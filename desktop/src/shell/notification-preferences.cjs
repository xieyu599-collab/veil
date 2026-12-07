const fs = require('node:fs')
const { atomicWritePrivateFile } = require('../security/private-file.cjs')

class NotificationPreferences {
  constructor(storagePath) { this.storagePath = storagePath; this.showReplyPreviews = true; this.load() }
  load() {
    try {
      const value = JSON.parse(fs.readFileSync(this.storagePath, 'utf8'))
      if (typeof value.showReplyPreviews === 'boolean') this.showReplyPreviews = value.showReplyPreviews
    } catch { /* Defaults to useful reply previews. */ }
  }
  get() { return { showReplyPreviews: this.showReplyPreviews } }
  save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).length !== 1 || typeof input.showReplyPreviews !== 'boolean') throw new Error('NOTIFICATION_PREFERENCES_INVALID')
    const previous = this.showReplyPreviews
    this.showReplyPreviews = input.showReplyPreviews
    try { atomicWritePrivateFile(this.storagePath, JSON.stringify(this.get())) }
    catch { this.showReplyPreviews = previous; throw new Error('NOTIFICATION_PREFERENCES_SAVE_FAILED') }
    return this.get()
  }
}
module.exports = { NotificationPreferences }
