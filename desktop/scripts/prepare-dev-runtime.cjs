const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')

function prepare() {
  const root = path.resolve(__dirname, '..')
  const source = path.join(root, 'node_modules/electron/dist/electron.exe')
  const icon = path.resolve(root, '../frontend/public/logos/veil-app.ico')
  const stat = fs.statSync(source)
  const stamp = createHash('sha256').update(`veil-runtime-v2:${stat.size}:${stat.mtimeMs}`).update(fs.readFileSync(icon)).digest('hex').slice(0, 12)
  // Keep Electron's resources beside the executable, so current source code
  // still runs in development mode. A new name avoids replacing a running exe.
  const runtimeDirectory = path.join(root, 'node_modules/.cache/co-worker-runtime', stamp)
  fs.mkdirSync(runtimeDirectory, { recursive: true })
  for (const item of fs.readdirSync(path.dirname(source), { withFileTypes: true })) {
    if (item.name === 'electron.exe' || /^(?:co-worker|veil).*\.exe$/i.test(item.name)) continue
    const destination = path.join(runtimeDirectory, item.name)
    if (fs.existsSync(destination)) continue
    const original = path.join(path.dirname(source), item.name)
    if (item.isDirectory()) fs.symlinkSync(original, destination, 'junction')
    else fs.linkSync(original, destination)
  }
  const target = path.join(runtimeDirectory, 'Veil.exe')
  if (!fs.existsSync(target)) {
    const temporary = `${target}.preparing.exe`
    try {
      fs.copyFileSync(source, temporary)
      execFileSync(path.join(root, 'node_modules/electron-winstaller/vendor/rcedit.exe'), [temporary,
        '--set-icon', icon, '--set-version-string', 'ProductName', 'Veil',
        '--set-version-string', 'FileDescription', 'Veil'], { windowsHide: true, stdio: 'pipe' })
      fs.renameSync(temporary, target)
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary) }
  }
  return target
}
if (require.main === module) process.stdout.write(prepare())
module.exports = { prepare }
