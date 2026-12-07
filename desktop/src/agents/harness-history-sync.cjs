// Counts and code locations only: never log an RPC body, URL, message or token.
function syncDiagnostic(error) {
  try {
    const code = /^LOCAL_[A-Z0-9_]+$/.test(error?.message || '') ? error.message
      : /^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code || '') ? error.code : 'HARNESS_HISTORY_SYNC_FAILED'
    const name = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AbortError'].includes(error?.name) ? error.name : 'Error'
    const site = String(error?.stack || '').split('\n').slice(1)
      .map(line => line.match(/^\s+at .*?[\\/](src[\\/](?:agents|workspace|shell|security)[\\/][A-Za-z0-9_.\\/-]+\.cjs:\d+:\d+)\)?$/)?.[1]).find(Boolean)
    return `${code} ${name}${site ? ' @ ' + site : ''}`
  } catch { return 'HARNESS_HISTORY_SYNC_FAILED Error' }
}

class HarnessHistorySync {
  constructor({ sync, enabled, paused = () => false, onStatus = () => {}, onError = () => {},
    now = Date.now, intervalMs = 30000, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { sync, enabled, paused, onStatus, onError, now, intervalMs, setTimer, clearTimer })
    this.closed = true; this.failures = 0; this.delay = intervalMs
  }
  start() {
    if (!this.closed) return
    this.closed = false; this.schedule(this.intervalMs)
  }
  schedule(delay) {
    if (this.closed) return
    this.clearTimer(this.timer)
    this.timer = this.setTimer(() => { this.timer = null; void this.tick() }, delay)
    this.timer?.unref?.()
  }
  tick() {
    if (this.closed) return Promise.resolve()
    if (this.pending) return this.pending
    this.pending = this.process().finally(() => {
      this.pending = null; this.schedule(this.delay)
    })
    return this.pending
  }
  publish(status, counts, error) {
    if (this.closed) return
    const snapshot = { status, checkedAt: new Date(this.now()).toISOString(), nextCheckAt: this.now() + this.delay }
    if (counts) for (const key of ['eligible', 'mirrored', 'running', 'skippedMissingLocal', 'deferred', 'failures']) {
      if (Number.isSafeInteger(counts[key]) && counts[key] >= 0) snapshot[key] = counts[key]
    }
    if (error) snapshot.error = syncDiagnostic(error)
    try { this.onStatus(snapshot) } catch (failure) { this.report(failure) }
  }
  report(error) { try { this.onError(error) } catch { /* Diagnostics must not stop the timer. */ } }
  backoff() { this.delay = Math.min(600000, this.intervalMs * 2 ** Math.min(++this.failures, 8)) }
  async process() {
    this.delay = this.intervalMs
    try {
      if (!this.enabled()) { this.failures = 0; this.publish('disabled'); return }
      if (this.paused()) { this.publish('busy'); return }
      const counts = await this.sync()
      if (counts?.failures > 0) this.backoff()
      else this.failures = 0
      this.publish(counts?.failures > 0 ? 'retrying' : 'idle', counts)
    } catch (error) {
      this.backoff(); this.report(error); this.publish('retrying', null, error)
    }
  }
  close() { this.closed = true; this.clearTimer(this.timer); this.timer = null }
}
module.exports = { HarnessHistorySync, syncDiagnostic }
