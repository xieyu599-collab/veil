const fs = require('node:fs')
const path = require('node:path')
const { Worker } = require('node:worker_threads')

// Loading this module never loads a PDF/Office parser or starts a worker.
const cache = new Map(), queue = []
let active = 0
const MAX_TEXT_CHARS = 24000
const FORMATS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'markdown', 'mdx', 'csv', 'json', 'ipynb', 'geojson'])
function readableDocument(file) {
  const extension = path.extname(file.name || '').slice(1).toLowerCase()
  return FORMATS.has(extension) || ['text/plain', 'text/markdown', 'text/csv', 'application/json'].includes(file.mimeType)
}
function pump() {
  while (active < 2 && queue.length) {
    const { file, resolve } = queue.shift()
    active++
    let worker, timer, settled = false
    const finish = value => {
      if (settled) return
      settled = true; clearTimeout(timer)
      void worker?.terminate()
      active--; resolve(value); pump()
    }
    try {
      worker = new Worker(path.join(__dirname, 'document-reader-worker.cjs'), {
        workerData: { file, maxChars: MAX_TEXT_CHARS },
        resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
      })
      timer = setTimeout(() => finish({ status: 'timeout', text: '', truncated: false }), 15000)
      worker.once('message', finish)
      worker.once('error', () => finish({ status: 'unavailable', text: '', truncated: false }))
      worker.once('exit', () => finish({ status: 'unavailable', text: '', truncated: false }))
    } catch { finish({ status: 'unavailable', text: '', truncated: false }) }
  }
}
async function inspectDocument(file, { signal } = {}) {
  if (signal?.aborted) throw Object.assign(new Error('AGENT_STOPPED'), { name: 'AbortError' })
  if (!readableDocument(file)) return { status: 'native', text: '', truncated: false }
  const stat = await fs.promises.lstat(file.path)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.size) throw new Error('LOCAL_ATTACHMENT_TAMPERED')
  const key = JSON.stringify([file.path, file.size, stat.mtimeMs])
  let pending = cache.get(key)
  if (!pending) {
    if (queue.length >= 64) return { status: 'busy', text: '', truncated: false }
    pending = new Promise(resolve => { queue.push({ file: { path: file.path, name: file.name, mimeType: file.mimeType, size: file.size }, resolve }); pump() })
    cache.set(key, pending)
    pending.then(value => { if (!['ready', 'empty', 'password'].includes(value.status) && cache.get(key) === pending) cache.delete(key) })
    if (cache.size > 64) cache.delete(cache.keys().next().value)
  }
  if (!signal) return pending
  return new Promise((resolve, reject) => {
    const abort = () => reject(Object.assign(new Error('AGENT_STOPPED'), { name: 'AbortError' }))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

module.exports = { inspectDocument, readableDocument, MAX_TEXT_CHARS }
