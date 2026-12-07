const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

// Match the user's local Start-DSH.ps1, without opening an external browser.
class HarnessNativeLauncher {
  constructor({ fetch = globalThis.fetch, spawnProcess = spawn, home = process.env.DSH_HOME ? path.dirname(process.env.DSH_HOME) : 'E:/DSH', node = 'D:/node.js/node.exe', now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
    Object.assign(this, { fetch, spawnProcess, home, node, now, sleep })
  }
  async probe() {
    try {
      const response = await this.fetch('http://127.0.0.1:18123/', { redirect: 'manual', signal: AbortSignal.timeout(1500) })
      const ready = [200, 301, 302, 303, 307, 308, 401, 403].includes(response.status)
      try { await response.body?.cancel() } catch { /* Probe bodies are never consumed. */ }
      return ready ? 'ready' : 'waiting'
    } catch (error) {
      // A slow or starting server must not be replaced by another process.
      return (error?.cause?.code || error?.code) === 'ECONNREFUSED' ? 'refused' : 'waiting'
    }
  }
  async available() { return await this.probe() === 'ready' }
  async ensure() {
    if (this.pending) return this.pending
    this.pending = this.start().finally(() => { this.pending = null })
    return this.pending
  }
  async start() {
    return this.waitForServer({ allowLaunch: true })
  }
  launch() {
    const entry = path.join(this.home, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
    if (!fs.existsSync(entry) || !fs.existsSync(this.node)) throw new Error('HARNESS_START_MISSING')
    const stdout = fs.openSync(path.join(this.home, 'web-current.log'), 'a')
    let stderr
    try {
      stderr = fs.openSync(path.join(this.home, 'web-current-errors.log'), 'a')
      const child = this.spawnProcess(this.node, [entry, 'web', '--host', '127.0.0.1', '--port', '18123', '--no-open'], {
        cwd: this.home, env: { ...process.env, DSH_HOME: path.join(this.home, 'data') },
        windowsHide: true, detached: true, stdio: ['ignore', stdout, stderr],
      })
      this.child = child
      this.childFailed = false
      child.once('error', () => { this.childFailed = true })
      child.once('exit', () => { this.childFailed = true })
      child.unref()
    } finally {
      fs.closeSync(stdout)
      if (stderr !== undefined) fs.closeSync(stderr)
    }
  }
  async waitForServer({ allowLaunch = false } = {}) {
    const deadline = this.now() + 90000
    const ownedChild = Boolean(this.child && !this.childFailed)
    let refusals = 0, launched = false
    while (this.now() < deadline) {
      const status = await this.probe()
      if (status === 'ready') return
      if (this.childFailed && (ownedChild || launched || !allowLaunch)) throw new Error('HARNESS_START_EXITED')
      refusals = status === 'refused' ? refusals + 1 : 0
      if (allowLaunch && !launched && !(this.child && !this.childFailed) && refusals >= 3) {
        this.launch(); launched = true; refusals = 0
      }
      await this.sleep(500)
    }
    throw new Error('HARNESS_START_TIMEOUT')
  }
}
module.exports = { HarnessNativeLauncher }
