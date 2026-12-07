const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const FILES = ['veil-workspace.json', 'veil-private/personal-memory.json', 'veil-private/history-settings.json', 'veil-private/harness-sessions.json', 'veil-private/memory.sqlite', 'veil-private/conversation-folders.json']
const TREES = ['attachments/', 'veil-private/content-blobs/']
const allowed = name => typeof name === 'string' && !name.includes('\\') && !name.split('/').some(part => !part || part === '.' || part === '..')
  && (FILES.includes(name) || TREES.some(prefix => name.startsWith(prefix)))
function inside(root, filename) {
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(filename))
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw Error('BACKUP_PATH_INVALID')
  return filename
}
function hash(filename) {
  const digest = crypto.createHash('sha256'), fd = fs.openSync(filename, 'r'), buffer = Buffer.alloc(512 * 1024)
  try { let size; while ((size = fs.readSync(fd, buffer, 0, buffer.length, null))) digest.update(buffer.subarray(0, size)) }
  finally { fs.closeSync(fd) }
  return digest.digest('hex')
}
function verify(directory) {
  const filename = path.join(directory, 'manifest.json')
  if (fs.statSync(filename).size > 16 * 1024 * 1024) throw Error('BACKUP_MANIFEST_INVALID')
  const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'))
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length > 100000
    || !manifest.files.some(row => row.path === 'veil-workspace.json')
    || new Set(manifest.files.map(row => row.path)).size !== manifest.files.length) throw Error('BACKUP_MANIFEST_INVALID')
  for (const row of manifest.files) {
    if (!allowed(row.path) || !Number.isSafeInteger(row.size) || row.size < 0 || !/^[a-f0-9]{64}$/.test(row.sha256)) throw Error('BACKUP_MANIFEST_INVALID')
    const source = inside(directory, path.join(directory, row.path))
    if (!fs.statSync(source).isFile() || fs.statSync(source).size !== row.size || hash(source) !== row.sha256) throw Error('BACKUP_CHECKSUM_FAILED')
  }
  const state = JSON.parse(fs.readFileSync(path.join(directory, 'veil-workspace.json'), 'utf8'))
  if (![1, 2, 3].includes(state.version) || !Array.isArray(state.groups) || !Array.isArray(state.messages)) throw Error('BACKUP_WORKSPACE_INVALID')
  return manifest
}
function backup(source, destination) {
  source = fs.realpathSync(source); destination = path.resolve(destination)
  const relative = path.relative(source, destination)
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) throw Error('BACKUP_DESTINATION_INVALID')
  fs.mkdirSync(destination, { mode: 0o700 }) // Existing destinations are never merged or overwritten.
  const names = FILES.filter(name => fs.existsSync(path.join(source, name)))
  function walk(name) {
    const filename = inside(source, path.join(source, name)), stat = fs.lstatSync(filename)
    if (stat.isSymbolicLink()) throw Error('BACKUP_PATH_INVALID')
    if (stat.isDirectory()) for (const item of fs.readdirSync(filename)) walk(name + '/' + item)
    else if (stat.isFile()) names.push(name)
  }
  for (const tree of TREES) if (fs.existsSync(path.join(source, tree))) walk(tree.slice(0, -1))
  const manifest = { version: 1, createdAt: new Date().toISOString(), files: [] }
  for (const name of names) {
    const input = inside(source, path.join(source, name)), output = path.join(destination, name)
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 })
    if (name.endsWith('.sqlite')) {
      const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(input, { readOnly: true })
      try { db.exec('PRAGMA busy_timeout=5000'); db.prepare('VACUUM INTO ?').run(output) } finally { db.close() }
    } else fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL)
    fs.chmodSync(output, 0o600)
    manifest.files.push({ path: name, size: fs.statSync(output).size, sha256: hash(output) })
  }
  fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 })
  verify(destination)
  return manifest
}
function restore(source, destination) {
  const manifest = verify(source)
  fs.mkdirSync(destination, { mode: 0o700 })
  for (const row of manifest.files) {
    const output = path.join(destination, row.path)
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 })
    fs.copyFileSync(inside(source, path.join(source, row.path)), output, fs.constants.COPYFILE_EXCL)
    fs.chmodSync(output, 0o600)
    if (hash(output) !== row.sha256) throw Error('BACKUP_CHECKSUM_FAILED')
  }
  return manifest
}
if (require.main === module) {
  try {
    const [command, source, destination] = process.argv.slice(2)
    if (!source || !path.isAbsolute(source) || (command !== 'verify' && (!destination || !path.isAbsolute(destination)))) throw Error('BACKUP_ARGUMENT_INVALID')
    const result = command === 'backup' ? backup(source, destination) : command === 'restore' ? restore(source, destination) : command === 'verify' ? verify(source) : null
    if (!result) throw Error('BACKUP_ARGUMENT_INVALID')
    console.log(JSON.stringify({ status: 'ok', files: result.files.length }))
  } catch { console.error('Memory backup operation failed. Check arguments, checksums, free space and permissions. Existing files are never overwritten.'); process.exitCode = 1 }
}
module.exports = { backup, restore, verify }
