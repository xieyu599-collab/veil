const fs = require('node:fs')
const { readCodexHistory } = require('./codex-history-client.cjs')

class CodexRelaySync {
  constructor({ sessions, runtimes, viewedGroups = () => [], readIndex = runtime => readCodexHistory(runtime, 'index'),
    intervalMs = 15000, onError = () => {}, watchFn = fs.watch }) {
    Object.assign(this, { sessions, runtimes, viewedGroups, readIndex, intervalMs, onError, watchFn })
    this.closed = true; this.watchers = []; this.watched = ''; this.failures = 0
  }
  start() { if (this.closed) { this.closed = false; this.schedule(2500) } }
  schedule(delay) {
    if (this.closed) return
    // Keep the earliest deadline: frequent writes must never postpone a read.
    const due = Date.now() + delay
    if (this.timer && this.due <= due) return
    clearTimeout(this.timer)
    this.due = due
    this.timer = setTimeout(() => { this.timer = null; this.due = 0; void this.tick() }, delay)
    this.timer.unref?.()
  }
  watch(runtimes) {
    const key = runtimes.map(r => r.home).join('\n')
    if (key === this.watched) return
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []; this.watched = key
    for (const runtime of runtimes) {
      try {
        const watcher = this.watchFn(runtime.home, { recursive: true }, (_event, filename) => {
          if (/\.jsonl$|state_\d+\.sqlite(?:-wal)?$/.test(String(filename))) {
            if (this.pending) this.dirty = true
            else this.schedule(800)
          }
        })
        watcher.on('error', () => { watcher.close(); this.watched = '' })
        this.watchers.push(watcher)
      } catch { /* Periodic catalogue checks remain available. */ }
    }
  }
  tick() {
    if (this.closed) return Promise.resolve()
    if (this.pending) return this.pending
    this.pending = this.sync().catch(error => { this.failures++; this.onError(error) }).finally(() => {
      this.pending = null
      const watching = this.viewedGroups().length || this.sessions.observedGroups().length
      const delay = this.dirty ? 800 : watching ? 1500 : Math.min(120000, this.intervalMs * 2 ** Math.min(this.failures, 3))
      this.dirty = false; this.schedule(delay)
    })
    return this.pending
  }
  async sync() {
    const runtimes = await this.runtimes()
    if (this.closed) return
    this.watch(runtimes)
    for (const runtime of runtimes) {
      let index = await this.readIndex(runtime)
      if (index.unavailable) {
        const result = await this.sessions.readHistory(runtime, 'list')
        index = { data: (result.data || []).map(row => ({ ...row, fingerprint: String(row.updatedAt), updatedAt: row.updatedAt * 1000 })) }
      }
      if (this.closed) return
      this.sessions.reconcile(runtime, index.data.filter(row => !row.modelProvider || row.modelProvider === runtime.provider))
    }
    // Never hydrate the whole catalogue. Only desktop views and active mobile
    // subscriptions get history reads, one at a time.
    const viewed = new Set([...this.sessions.observedGroups(), ...this.viewedGroups()])
    for (const groupId of viewed) {
      if (this.closed) return
      const link = this.sessions.links[groupId]
      if (!link || link.source !== 'relay' || this.sessions.running.has(groupId)) continue
      if (!link.historyLoaded || link.nativeFingerprint !== link.importedFingerprint || this.sessions.externalRunning.has(groupId) || this.sessions.needsCatchup?.(groupId)) {
        try { await this.sessions.refresh(groupId) } catch (error) { this.onError(error) }
      }
    }
    this.failures = 0
  }
  close() {
    this.closed = true; clearTimeout(this.timer); this.timer = null; this.due = 0
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []; this.watched = ''
  }
}

module.exports = { CodexRelaySync }
