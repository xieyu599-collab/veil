const fs = require('node:fs')
const path = require('node:path')

function desktopCodexExecutables(localAppData, options = {}) {
  const pathApi = options.platform === 'win32' ? path.win32 : path
  const bin = pathApi.join(localAppData, 'OpenAI', 'Codex', 'bin')
  try {
    return (options.readdirFn || fs.readdirSync)(bin, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .flatMap(entry => {
        const executable = pathApi.join(bin, entry.name, 'codex.exe')
        try {
          const stat = (options.statFn || fs.statSync)(executable)
          return stat.isFile() ? [{ executable, modified: stat.mtimeMs }] : []
        } catch { return [] }
      })
      .sort((left, right) => right.modified - left.modified)
      .slice(0, 8)
      .map(entry => entry.executable)
  } catch { return [] }
}

module.exports = { desktopCodexExecutables }
