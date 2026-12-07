const test = require('node:test')
const assert = require('node:assert/strict')
const { HarnessHistorySync, syncDiagnostic } = require('../../src/agents/harness-history-sync.cjs')

function fixture(options = {}) {
  const statuses = [], errors = [], timers = []
  const state = { enabled: true, paused: false, calls: 0 }
  const watcher = new HarnessHistorySync({
    sync: async () => { state.calls++; return { eligible: 3, mirrored: 1, running: 1, skippedMissingLocal: 1, deferred: 0, failures: 0, privateText: 'never publish' } },
    enabled: () => state.enabled, paused: () => state.paused, now: () => 1000,
    onStatus: status => statuses.push(status), onError: error => errors.push(error),
    setTimer: (fn, delay) => { const timer = { fn, delay, unref() {} }; timers.push(timer); return timer },
    clearTimer: timer => { if (timer) timer.cancelled = true }, ...options,
  })
  const fire = async () => { timers.at(-1).fn(); await watcher.pending }
  return { watcher, state, statuses, errors, timers, fire }
}

test('global background collection works without a native view and respects disabled and foreground states', async t => {
  const f = fixture(); t.after(() => f.watcher.close())
  f.state.enabled = false
  f.watcher.start(); f.watcher.start()
  assert.equal(f.timers.length, 1)
  await f.fire(); assert.equal(f.state.calls, 0); assert.equal(f.statuses.at(-1).status, 'disabled')
  f.state.enabled = true; f.state.paused = true
  await f.fire(); assert.equal(f.state.calls, 0); assert.equal(f.statuses.at(-1).status, 'busy')
  f.state.paused = false
  await f.fire()
  assert.equal(f.state.calls, 1)
  assert.equal(f.statuses.at(-1).mirrored, 1)
  assert.equal(f.statuses.at(-1).skippedMissingLocal, 1)
  assert.equal(f.statuses.at(-1).nextCheckAt, 31000)
  assert.doesNotMatch(JSON.stringify(f.statuses), /privateText|never publish/)
})

test('overlapping background ticks share work, and shutdown prevents status writes or more timers', async () => {
  let finish, calls = 0
  const f = fixture({ sync: () => { calls++; return new Promise(resolve => { finish = resolve }) } })
  f.watcher.start()
  const first = f.watcher.tick()
  assert.equal(f.watcher.tick(), first)
  assert.equal(calls, 1)
  f.watcher.close(); finish({ failures: 0 }); await first
  assert.equal(f.statuses.length, 0)
  assert.equal(f.timers.length, 1)
  assert.equal(f.timers[0].cancelled, true)
})

test('offline and partially failed passes back off and a successful pass resets the delay', async t => {
  const f = fixture(); t.after(() => f.watcher.close())
  f.watcher.sync = async () => { throw Object.assign(Error('not logged'), { code: 'ECONNREFUSED' }) }
  f.watcher.start()
  await f.fire(); assert.equal(f.timers.at(-1).delay, 60000)
  await f.fire(); assert.equal(f.timers.at(-1).delay, 120000)
  f.watcher.sync = async () => ({ failures: 1, mirrored: 2 })
  await f.fire(); assert.equal(f.timers.at(-1).delay, 240000)
  assert.equal(f.statuses.at(-1).status, 'retrying')
  for (let i = 0; i < 6; i++) await f.fire()
  assert.equal(f.timers.at(-1).delay, 600000)
  f.watcher.sync = async () => ({ failures: 0, mirrored: 3 })
  await f.fire()
  assert.equal(f.timers.at(-1).delay, 30000)
  assert.equal(f.statuses.at(-1).status, 'idle')
})

test('broken settings, status persistence and diagnostics never lose the next background tick', async t => {
  let errorCalls = 0
  const f = fixture({ enabled: () => { throw Error('invalid settings') }, onError: () => { errorCalls++; throw Error('broken diagnostics') } })
  t.after(() => f.watcher.close()); f.watcher.start()
  await f.fire()
  assert.equal(errorCalls, 1)
  assert.equal(f.timers.at(-1).delay, 60000)
  f.watcher.enabled = () => true
  f.watcher.onStatus = () => { throw Error('disk unavailable') }
  await f.fire()
  assert.equal(errorCalls, 2)
  assert.equal(f.timers.at(-1).delay, 30000)
})

test('diagnostics contain only fixed codes, error classes and source locations', () => {
  const error = Object.assign(Error('password=private-value https://localhost/?token=private-value'), { code: 'EACCES', name: 'TypeError' })
  error.stack = error.message + '\n    at capture (E:\\Veil\\desktop\\src\\agents\\agent-model-service.cjs:108:20)'
  assert.equal(syncDiagnostic(error), 'EACCES TypeError @ src\\agents\\agent-model-service.cjs:108:20')
  error.message = 'LOCAL_HARNESS_LIMIT'
  assert.ok(syncDiagnostic(error).startsWith('LOCAL_HARNESS_LIMIT'))
  error.code = 'BAD\npassword=private-value'; error.name = 'private-value'; error.message = 'private-value'; error.stack = 'private-value'
  assert.equal(syncDiagnostic(error), 'HARNESS_HISTORY_SYNC_FAILED Error')
})
