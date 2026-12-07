const path = require('node:path')
const { Worker } = require('node:worker_threads')

// Native history is parsed and bounded off the Electron main thread. This
// process never resumes a thread and never starts a model turn.
function readCodexHistory(runtime, action, options = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, action === 'index' ? 'codex-relay-index-worker.cjs' : action === 'tail' ? 'codex-relay-tail-worker.cjs' : 'codex-history-worker.cjs'), {
      workerData: { runtime, action, options },
    })
    let settled = false
    let childPid
    const finish = (error, result) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      if (childPid) { try { process.kill(childPid) } catch { /* already exited */ } }
      void worker.terminate()
      if (error) reject(new Error(error)); else resolve(result)
    }
    const timer = setTimeout(() => finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE'), action === 'native-pump' ? 30 * 60 * 1000 : ['index', 'tail'].includes(action) ? 10000 : 95000)
    worker.on('message', value => {
      if (value.kind === 'child') { childPid = value.pid; return }
      finish(value.error, value.result)
    })
    worker.on('error', () => finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE'))
    worker.on('exit', () => { if (!settled) finish('LOCAL_CODEX_DESKTOP_UNAVAILABLE') })
  })
}

module.exports = { readCodexHistory }
