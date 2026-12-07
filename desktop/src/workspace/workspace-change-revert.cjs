const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { systemChildEnvironment, searchPath } = require('../agents/cli/cli-discovery.cjs')

const operations = new Map()
function git(cwd, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.autocrlf=false', '-c', `core.attributesFile=${path.join(cwd, '.empty-attributes')}`, '-C', cwd, ...args], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...systemChildEnvironment(), PATH: searchPath(), GIT_ATTR_NOSYSTEM: '1' },
    })
    let output = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('LOCAL_CHANGE_REVERT_FAILED')) }, 15000)
    child.stdin.on('error', () => {})
    child.stdout.on('data', chunk => { if (output.length < 65536) output += chunk.toString() })
    child.stderr.on('data', () => {})
    child.on('error', () => { clearTimeout(timer); reject(new Error('LOCAL_CHANGE_GIT_UNAVAILABLE')) })
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output.trim()) : reject(new Error('LOCAL_CHANGE_CONFLICT')) })
    child.stdin.end(input)
  })
}

function selectedPatch(content, filename) {
  if (typeof filename !== 'string' || !filename || filename.length > 4096
      || /[\u0000-\u001f\u007f\\]/.test(filename) || path.posix.isAbsolute(filename)
      || filename.split('/').some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')
      || (process.platform === 'win32' && filename.includes(':'))
      || /^[A-Za-z]:/.test(filename)) throw new Error('LOCAL_CHANGE_PATH_INVALID')
  const chunks = String(content || '').split(/(?=^diff --git )/m)
  const matches = chunks.filter(chunk => {
    const header = chunk.split('\n@@')[0].split(/\r?\n/)
    return header[0] === `diff --git a/${filename} b/${filename}`
  })
  if (matches.length !== 1) throw new Error('LOCAL_CHANGE_PATH_INVALID')
  const lines = matches[0].split('\n')
  while (lines.at(-1) === '') lines.pop()
  if (lines.some(line => /\[redacted[^\]]*\]/i.test(line))) throw new Error('LOCAL_CHANGE_CONFLICT')
  const hunk = lines.findIndex(line => line.startsWith('@@'))
  const header = hunk < 0 ? lines : lines.slice(0, hunk)
  const allowed = new Set([`diff --git a/${filename} b/${filename}`, `--- a/${filename}`, `+++ b/${filename}`,
    '--- /dev/null', '+++ /dev/null', 'new file mode 100644', 'deleted file mode 100644'])
  if (header.some(line => !allowed.has(line))) throw new Error('LOCAL_CHANGE_PATH_INVALID')
  if (hunk < 0 && header.some(line => ['new file mode 100644', 'deleted file mode 100644'].includes(line))) return header.slice(0, 2).join('\n') + '\n'
  if (!header.some(line => line.startsWith('--- ')) || !header.some(line => line.startsWith('+++ '))) throw new Error('LOCAL_CHANGE_PATH_INVALID')
  return lines.join('\n') + '\n'
}

function validatePath(root, filename) {
  let current = root
  for (const part of filename.split('/')) {
    current = path.join(current, part)
    try {
      const stat = fs.lstatSync(current)
      if (stat.isSymbolicLink()) throw new Error('LOCAL_CHANGE_PATH_INVALID')
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

async function revertWorkspaceChange({ workdir, content, filename, authorize = () => {} }) {
  const root = fs.realpathSync(workdir)
  const patch = selectedPatch(content, filename)
  const hunkIndex = patch.indexOf('\n@@')
  const headerEnd = hunkIndex < 0 ? patch.length : hunkIndex
  const isolatedPatch = patch.slice(0, headerEnd)
    .replace(`diff --git a/${filename} b/${filename}`, 'diff --git a/content b/content')
    .replace(`--- a/${filename}`, '--- a/content')
    .replace(`+++ b/${filename}`, '+++ b/content') + patch.slice(headerEnd)
  const key = process.platform === 'win32' ? root.toLowerCase() : root
  const previous = operations.get(key) || Promise.resolve()
  const operation = previous.catch(() => {}).then(async () => {
    authorize()
    if (fs.realpathSync(workdir) !== root) throw new Error('LOCAL_CHANGE_PATH_INVALID')
    validatePath(root, filename)
    const target = path.join(root, filename)
    const read = file => { try { return fs.readFileSync(file) } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
    const original = read(target)
    const mode = original === null ? 0o644 : fs.statSync(target).mode
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-revert-'))
    let staged = ''
    try {
      const copy = path.join(scratch, 'content')
      fs.writeFileSync(path.join(scratch, '.empty-attributes'), '')
      fs.mkdirSync(path.dirname(copy), { recursive: true })
      if (original !== null) fs.writeFileSync(copy, original)
      const args = ['apply', '--reverse', '--whitespace=nowarn']
      try { await git(scratch, [...args, '--check', '-'], isolatedPatch) }
      catch (error) {
        if (error.message !== 'LOCAL_CHANGE_CONFLICT') throw error
        await git(scratch, args.filter(arg => arg !== '--reverse').concat('--check', '-'), isolatedPatch)
        return true
      }
      await git(scratch, [...args, '-'], isolatedPatch)
      const restored = read(copy)
      authorize()
      if (fs.realpathSync(workdir) !== root) throw new Error('LOCAL_CHANGE_PATH_INVALID')
      validatePath(root, filename)
      const current = read(target)
      if (original === null ? current !== null : current === null || !original.equals(current)) throw new Error('LOCAL_CHANGE_CONFLICT')
      if (restored === null) fs.unlinkSync(target)
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        staged = path.join(path.dirname(target), `.co-worker-revert-${randomUUID()}`)
        fs.writeFileSync(staged, restored, { flag: 'wx', mode })
        fs.renameSync(staged, target)
        staged = ''
      }
      return true
    } finally {
      if (staged) fs.rmSync(staged, { force: true })
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })
  operations.set(key, operation)
  try { return await operation }
  finally { if (operations.get(key) === operation) operations.delete(key) }
}

module.exports = { revertWorkspaceChange, selectedPatch }
