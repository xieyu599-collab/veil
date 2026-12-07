const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const execute = promisify(execFile)
let attempt
let maintenance = { status: 'idle' }
const PACKAGES = { ruamel:'ruamel.yaml', dotenv:'python-dotenv', fire:'fire', httpx:'httpx', rich:'rich', tenacity:'tenacity', tomli_w:'tomli-w', requests:'requests', truststore:'truststore', openai:'openai', jinja2:'jinja2', pydantic:'pydantic', prompt_toolkit:'prompt_toolkit', croniter:'croniter', snowballstemmer:'snowballstemmer', packaging:'packaging', markdown:'markdown', certifi:'certifi' }
PACKAGES.acp = 'agent-client-protocol'
// Bounded, single-flight repair of a known dependency in the native runtime.
// Never infer a package name or shell command from arbitrary diagnostic text.
function repairHermesAtStartup() {
  if (attempt) return attempt
  attempt = (async () => {
    if (process.platform !== 'win32') return { status: 'skipped' }
    const home = process.env.HERMES_HOME || 'E:/Hermes'
    const launcher = path.join(home, 'bin/hermes.exe')
    if (!fs.existsSync(launcher)) return { status: 'skipped' }
    const run = (file, args, timeout = 20000) => execute(file, args, { windowsHide: true, timeout, maxBuffer: 128 * 1024 })
    const script = fs.readFileSync(launcher).toString('latin1').match(/#!([^\r\n]+python\.exe) -I\r?\n/i)?.[1]
    if (!script || !fs.existsSync(script)) return { status: 'unresolved' }
    const relative = path.relative(fs.realpathSync(home), fs.realpathSync(script))
    if (relative.startsWith('..') || path.isAbsolute(relative)) return { status: 'unresolved' }
    const manifest = fs.readFileSync(path.join(home, 'hermes-agent/pyproject.toml'), 'utf8')
    const deadline = Date.now() + 180000
    for (let count = 0; count <= 12 && Date.now() < deadline; count++) {
      try { await run(launcher, ['chat', '--help']); await run(launcher, ['acp', '--check']); return { status: count ? 'repaired' : 'ready' } }
      catch (error) {
        const missing = `${error.stderr || ''}\n${error.stdout || ''}`.match(/No module named '([^']+)'/)?.[1]?.split('.')[0]
        const name = PACKAGES[missing]
        if (!name || count === 12) return { status:'unresolved', reason:'dependency-or-runtime', missing }
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const version = manifest.match(new RegExp(`"${escaped}==([0-9][0-9a-zA-Z.+-]*)(?:; python_version >= '3.14')?"`))?.[1]
        if (!version) return { status:'unresolved', reason:'unverified-dependency', missing }
        maintenance = { status: 'repairing' }
        await run(script, ['-I', '-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', `${name}==${version}`], Math.max(1, Math.min(90000, deadline-Date.now())))
      }
    }
    return { status:'unresolved', reason:'repair-limit' }
  })().catch(() => ({ status: 'unresolved' })).then(result => { maintenance = result; return result })
  return attempt
}
module.exports = { repairHermesAtStartup, hermesMaintenanceStatus: () => maintenance.status }
