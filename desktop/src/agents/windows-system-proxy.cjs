const { execFile } = require('node:child_process')
const path = require('node:path')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)
const PROXY_KEY = /^(?:https?|all)_proxy$/i

function proxyAddress(value) {
  try {
    const address = String(value || '').trim()
    if (!address) return ''
    const url = new URL(address.includes('://') ? address : `http://${address}`)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
        || url.pathname !== '/' || url.search || url.hash) return ''
    return url.href
  } catch {
    return ''
  }
}

function windowsProxyEnvironment(settings = {}) {
  if (settings.enabled !== 1 || typeof settings.server !== 'string') return {}
  const routes = new Map()
  for (const entry of settings.server.split(';')) {
    const separator = entry.indexOf('=')
    const protocol = separator < 0 ? '*' : entry.slice(0, separator).trim().toLowerCase()
    routes.set(protocol, entry.slice(separator + 1).trim())
  }
  const result = {}
  for (const [protocol, key] of [['http', 'HTTP_PROXY'], ['https', 'HTTPS_PROXY']]) {
    const address = proxyAddress(routes.get(protocol) ?? routes.get('*'))
    if (address) result[key] = address
  }
  if (!Object.keys(result).length) return result
  const bypass = ['localhost', '127.0.0.1', '::1']
  for (const entry of String(settings.bypass || '').split(';')) {
    const host = entry.trim()
    // NO_PROXY supports domain suffixes, but not WinINET's <local> or IP globs.
    if (host === '*' || /^(?:\*\.)?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(host)) {
      bypass.push(host.replace(/^\*\./, '.'))
    }
  }
  result.NO_PROXY = [...new Set(bypass)].join(',')
  return result
}

async function resolveWindowsProxyEnvironment(source, options = {}) {
  // Empty explicit values can deliberately disable inherited proxy settings.
  if (Object.keys(source).some(key => PROXY_KEY.test(key))) return {}
  const script = "$p = Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop; @{ enabled = $p.ProxyEnable; server = $p.ProxyServer; bypass = $p.ProxyOverride } | ConvertTo-Json -Compress"
  const executable = path.win32.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  try {
    const result = await (options.execFileFn || execFileAsync)(executable,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 3000, maxBuffer: 65536 })
    const env = windowsProxyEnvironment(JSON.parse(result.stdout))
    // Preserve user-defined bypass rules, including an explicitly empty value.
    if (Object.keys(source).some(key => /^no_proxy$/i.test(key))) delete env.NO_PROXY
    return env
  } catch {
    return {}
  }
}

module.exports = { windowsProxyEnvironment, resolveWindowsProxyEnvironment }
