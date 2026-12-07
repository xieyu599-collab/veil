const fs = require('node:fs')
const path = require('node:path')
const { redactSecrets } = require('../security/secret-redaction.cjs')

// A GUI application's inherited stdout/stderr can disappear with its launcher.
// Logging an uncaught pipe error to that same pipe causes an exception loop.
function createMainFaultRecorder(getUserData) {
  return (kind, detail) => {
    try {
      const text = redactSecrets(String(detail?.stack || detail?.message || detail || '').slice(0, 4000))
      const file = path.join(getUserData(), 'veil-diagnostics.log')
      try {
        if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.1`)
      } catch { /* first entry or unavailable rotation */ }
      fs.appendFileSync(file, `${new Date().toISOString()} ${kind} ${text}\n`, { mode: 0o600 })
    } catch { /* Diagnostics must never throw or write to a broken console. */ }
  }
}

module.exports = { createMainFaultRecorder }
