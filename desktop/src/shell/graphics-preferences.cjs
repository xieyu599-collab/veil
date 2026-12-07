const fs = require('node:fs')
const path = require('node:path')

// Must run before app.whenReady. This is a machine-local preference, not a
// blanket GPU workaround for every installation or a renderer-controlled flag.
function applyGraphicsPreferences(app) {
  try {
    const current = path.join(app.getPath('userData'), 'veil-graphics.json')
    // Read before app.ready; the legacy filename is migrated after locking.
    const file = fs.existsSync(current) ? current : path.join(app.getPath('userData'), 'meldwork-graphics.json')
    if (fs.statSync(file).size > 1024) return false
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (value?.version !== 1 || value.hardwareAcceleration !== false) return false
    app.disableHardwareAcceleration()
    return true
  } catch { return false }
}
module.exports = { applyGraphicsPreferences }
