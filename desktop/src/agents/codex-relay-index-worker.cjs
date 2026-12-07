const fs = require('node:fs')
const path = require('node:path')
const { workerData, parentPort } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const { redactSecrets } = require('../security/secret-redaction.cjs')

// Read the native catalogue without launching Codex, migrating its database,
// hydrating conversations, or obtaining API credentials.
function readIndex(home) {
  const root = path.resolve(home)
  const found = new Map(), names = new Map(), pending = [path.join(root, 'sessions')]
  try {
    const index = path.join(root, 'session_index.jsonl')
    if (fs.statSync(index).size <= 4 * 1024 * 1024) for (const line of fs.readFileSync(index, 'utf8').split('\n')) {
      try { const row = JSON.parse(line); names.set(row.id, row) } catch { /* truncated in-progress line */ }
    }
  } catch { /* optional native names index */ }
  let visited = 0
  while (pending.length && visited++ < 4096 && found.size < 2000) {
    const directory = pending.pop()
    let entries
    try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) { pending.push(file); continue }
      const id = entry.name.match(/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i)?.[1]
      if (!id) continue
      let fd
      try {
        const stat = fs.statSync(file)
        fd = fs.openSync(file, 'r')
        const bytes = Buffer.alloc(Math.min(512 * 1024, stat.size))
        const count = fs.readSync(fd, bytes, 0, bytes.length, 0)
        const record = JSON.parse(bytes.subarray(0, count).toString('utf8').split('\n')[0])
        if (record.type !== 'session_meta' || record.payload?.id !== id || !path.isAbsolute(record.payload.cwd || '')) continue
        found.set(id, { id, rollout_path: file, cwd: record.payload.cwd, fromHeader: true, title: names.get(id)?.thread_name || 'Codex',
          created_at_ms: Date.parse(record.payload.timestamp) || 0, updated_at_ms: stat.mtimeMs, source: record.payload.source })
      } catch { /* a new rollout can still be writing its header */ }
      finally { if (fd !== undefined) fs.closeSync(fd) }
    }
  }
  const files = fs.readdirSync(home).filter(name => /^state_\d+\.sqlite$/.test(name))
    .sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))
  let database
  const rows = new Map(found)
  try {
    if (!files.length) throw new Error('no-index')
    database = new DatabaseSync(path.join(home, files[0]), { readOnly: true, timeout: 1000 })
    database.exec('PRAGMA query_only=ON')
    const columns = new Set(database.prepare('PRAGMA table_info(threads)').all().map(row => row.name))
    if (!['id', 'rollout_path', 'cwd', 'updated_at'].every(name => columns.has(name))) throw new Error('schema')
    const selected = ['id', 'rollout_path', 'cwd', 'updated_at', 'created_at', 'title', 'name', 'archived', 'source', 'model_provider', 'updated_at_ms', 'created_at_ms']
      .filter(name => columns.has(name))
    for (const row of database.prepare(`SELECT ${selected.join(',')} FROM threads ORDER BY updated_at DESC LIMIT 2000`).all()) {
      // The CLI may retain an old absolute rollout path after CODEX_HOME was
      // moved. A matching real file inside this home is authoritative.
      rows.set(row.id, { ...row, ...(found.has(row.id) ? { rollout_path: found.get(row.id).rollout_path } : {}) })
    }
  } catch { /* File headers remain a read-only fallback for an unavailable index. */ }
  finally { database?.close() }
  return { data: [...rows.values()].flatMap(row => {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.id || '') || !path.isAbsolute(row.cwd || '')) return []
      const file = path.resolve(row.rollout_path || '')
      const relative = path.relative(path.resolve(home), file)
      if (relative.startsWith('..') || path.isAbsolute(relative)) return []
      let stat
      try { stat = fs.statSync(file); if (!stat.isFile()) return [] } catch { return [] }
      const indexName = names.get(row.id)
      const named = indexName && Date.parse(indexName.updated_at) >= (Number(row.updated_at_ms) || Number(row.updated_at) * 1000 || 0)
        ? indexName.thread_name : ''
      const name = redactSecrets(String(named || row.name || row.title || 'Codex').replace(/[\r\n]+/g, ' ').slice(0, 160))
      return [{ id: row.id, name, cwd: row.cwd, cwdFromHeader: row.fromHeader === true, updatedAt: Math.max(Number(row.updated_at_ms) || Number(row.updated_at) * 1000 || 0, stat.mtimeMs),
        createdAt: Number(row.created_at_ms) || Number(row.created_at) * 1000 || 0,
        archived: Boolean(row.archived), modelProvider: row.model_provider, source: row.source,
        fingerprint: `${stat.size}:${stat.mtimeMs}`, file }]
    }).sort((a, b) => b.updatedAt - a.updatedAt) }
}

try { parentPort.postMessage({ result: readIndex(workerData.runtime.home) }) }
catch { parentPort.postMessage({ error: 'LOCAL_CODEX_DESKTOP_UNAVAILABLE' }) }
