const path = require('node:path')

// Codex rollouts can spell the same Windows directory as E:\work or
// \\?\E:\work. Comparing spellings must not change a permission boundary.
function pathIdentity(value, platform = process.platform) {
  if (platform !== 'win32') return path.resolve(value)
  let normalized = path.win32.normalize(value)
  if (normalized.startsWith('\\\\?\\UNC\\')) normalized = '\\\\' + normalized.slice(8)
  else if (/^\\\\\?\\[A-Za-z]:\\/.test(normalized)) normalized = normalized.slice(4)
  return path.win32.resolve(normalized).replace(/\\+$/, '').toLowerCase()
}

function equivalentPath(left, right, platform = process.platform) {
  return typeof left === 'string' && typeof right === 'string'
    && pathIdentity(left, platform) === pathIdentity(right, platform)
}

module.exports = { pathIdentity, equivalentPath }
