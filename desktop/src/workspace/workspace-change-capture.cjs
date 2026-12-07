const fs = require('node:fs/promises')
const fsConstants = require('node:fs').constants
const path = require('node:path')
const crypto = require('node:crypto')
const { TextDecoder } = require('node:util')
const { redactSecrets } = require('../security/secret-redaction.cjs')

const MAX_SCANNED_ENTRIES = 3000
const MAX_TRACKED_FILES = 2400
const MAX_FILE_BYTES = 384 * 1024
const MAX_CAPTURED_BYTES = 12 * 1024 * 1024
const MAX_CHANGED_FILES = 80
const MAX_TOTAL_DIFF_BYTES = 480 * 1024
const MAX_DIFF_BYTES_PER_FILE = 384 * 1024
const SKIPPED_DIRECTORIES = new Set([
  '.git', '.veil-input', '.veil-output', '.cache', '.next', '.nuxt',
  '.turbo', 'build', 'coverage', 'dist', 'node_modules',
])
const SECRET_DIRECTORY = /^(?:credentials?|secrets?)$/i
const SECRET_FILE_PATTERN = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|id_(?:rsa|ed25519|ecdsa).*|.*\.(?:pem|key|p12|pfx|keystore|crt))$/i

function safeSegment(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240
    && value !== '.' && value !== '..'
    && !/[\u0000-\u001f\u007f/\\]/.test(value)
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate)
  return Boolean(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative))
}

function samePath(left, right) {
  const normalize = value => path.normalize(value).replace(/^\\\\\?\\/u, '')
  const normalizedLeft = normalize(left)
  const normalizedRight = normalize(right)
  if (normalizedLeft === normalizedRight) return true
  return process.platform === 'win32'
    && normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
}

function isSecretPath(segments) {
  return segments.some((segment, index) => (
    (index < segments.length - 1 && SECRET_DIRECTORY.test(segment))
    || SECRET_FILE_PATTERN.test(segment)
  ))
}

function fileSignature(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.dev}:${stat.ino}`
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

async function stableRead(filename, root, expectedStat, signal) {
  if (signal?.aborted || expectedStat.size > MAX_FILE_BYTES) return null
  let handle
  try {
    const realPath = await fs.realpath(filename)
    if (!isInside(root, realPath)) return null
    const noFollow = process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0)
    handle = await fs.open(filename, fsConstants.O_RDONLY | noFollow)
    const before = await handle.stat()
    if (!before.isFile() || fileSignature(before) !== fileSignature(expectedStat)) return null
    const bytes = await handle.readFile()
    const after = await handle.stat()
    const finalStat = await fs.lstat(filename)
    const finalPath = await fs.realpath(filename)
    if (signal?.aborted || !finalStat.isFile() || finalStat.isSymbolicLink()
        || !samePath(finalPath, realPath) || !isInside(root, finalPath)
        || fileSignature(after) !== fileSignature(before)
        || bytes.length !== after.size) return null
    return bytes
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function scanWorkspace(workdir, { signal, excludePaths = [] } = {}) {
  if (typeof workdir !== 'string' || !path.isAbsolute(workdir)) return null
  let root
  try {
    root = await fs.realpath(path.resolve(String(workdir || '')))
    const rootStat = await fs.stat(root)
    if (!rootStat.isDirectory()) return null
  } catch {
    return null
  }

  const files = new Map()
  const excluded = excludePaths.filter(value => typeof value === 'string' && path.isAbsolute(value))
    .map(value => path.resolve(value))
  const excludedPath = filename => excluded.some(value => samePath(value, filename) || isInside(value, filename)
    || (samePath(path.dirname(value), path.dirname(filename))
      && path.basename(filename).startsWith(`.${path.basename(value)}.`) && filename.endsWith('.tmp')))
  let scannedEntries = 0
  let capturedBytes = 0
  let complete = true
  const visit = async (directory, segments) => {
    if (signal?.aborted || !complete) return
    let entries
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch {
      complete = false
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (signal?.aborted) {
        complete = false
        return
      }
      scannedEntries += 1
      if (scannedEntries > MAX_SCANNED_ENTRIES || files.size >= MAX_TRACKED_FILES) {
        complete = false
        return
      }
      if (!safeSegment(entry.name) || entry.isSymbolicLink()) continue
      if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) continue
      const nextSegments = [...segments, entry.name]
      if (isSecretPath(nextSegments)) continue
      const filename = path.join(directory, entry.name)
      if (excludedPath(filename)) continue
      let stat
      let realPath
      try {
        stat = await fs.lstat(filename)
        if (stat.isSymbolicLink()) continue
        realPath = await fs.realpath(filename)
        if (!isInside(root, realPath)) continue
        if (excludedPath(realPath)) continue
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        await visit(realPath, nextSegments)
        if (!complete) return
        continue
      }
      if (!stat.isFile()) continue
      const relativePath = nextSegments.join('/')
      if (relativePath.length > 1000 || relativePath.includes('\\')) continue
      const entryState = { signature: fileSignature(stat), size: stat.size, hash: '', text: null }
      if (stat.size <= MAX_FILE_BYTES && capturedBytes + stat.size <= MAX_CAPTURED_BYTES) {
        const bytes = await stableRead(filename, root, stat, signal)
        if (bytes) {
          entryState.hash = sha256(bytes)
          capturedBytes += bytes.length
          if (!bytes.includes(0)) {
            try { entryState.text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* binary */ }
          }
        }
      }
      files.set(relativePath, entryState)
    }
  }

  await visit(root, [])
  return { root, complete: complete && !signal?.aborted, files, excludePaths: excluded }
}

async function captureWorkspaceChangeBaseline(workdir, options) {
  return scanWorkspace(workdir, options)
}

function myersLineDiff(before, after) {
  const left = before === '' ? [] : before.split('\n')
  const right = after === '' ? [] : after.split('\n')
  if (left.at(-1) === '') left.pop()
  if (right.at(-1) === '') right.pop()
  const maximum = left.length + right.length
  const vector = new Map([[1, 0]])
  const trace = []
  let traceSize = 0
  let editDistance = 0
  let finished = false
  for (let distance = 0; distance <= maximum; distance += 1) {
    trace.push(new Map(vector))
    traceSize += vector.size
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      let x
      if (diagonal === -distance
          || (diagonal !== distance
            && (vector.get(diagonal - 1) ?? -1) < (vector.get(diagonal + 1) ?? -1))) {
        x = vector.get(diagonal + 1) || 0
      } else {
        x = (vector.get(diagonal - 1) || 0) + 1
      }
      let y = x - diagonal
      while (x < left.length && y < right.length && left[x] === right[y]) {
        x += 1
        y += 1
      }
      vector.set(diagonal, x)
      if (x >= left.length && y >= right.length) {
        editDistance = distance
        finished = true
        break
      }
    }
    if (finished) break
    if (traceSize > 160000) return null
  }
  if (!finished) return null

  let x = left.length
  let y = right.length
  const operations = []
  for (let distance = editDistance; distance >= 0; distance -= 1) {
    const previous = trace[distance]
    const diagonal = x - y
    const previousDiagonal = diagonal === -distance
      || (diagonal !== distance
        && (previous.get(diagonal - 1) ?? -1) < (previous.get(diagonal + 1) ?? -1))
      ? diagonal + 1 : diagonal - 1
    const previousX = previous.get(previousDiagonal) || 0
    const previousY = previousX - previousDiagonal
    while (x > previousX && y > previousY) {
      operations.push({ kind: 'equal', text: left[x - 1] })
      x -= 1
      y -= 1
    }
    if (distance === 0) break
    if (x === previousX) {
      operations.push({ kind: 'added', text: right[y - 1] })
      y -= 1
    } else {
      operations.push({ kind: 'removed', text: left[x - 1] })
      x -= 1
    }
  }
  return operations.reverse()
}

function patchForFile(relativePath, beforeText, afterText, status) {
  const escapedPath = relativePath.replace(/[\r\n]/g, '')
  // NUL is excluded from captured text files, so it can distinguish an
  // unterminated final line while Myers compares the original line endings.
  const before = beforeText || ''
  const after = afterText || ''
  const operations = myersLineDiff(
    before && !before.endsWith('\n') ? `${before}\u0000` : before,
    after && !after.endsWith('\n') ? `${after}\u0000` : after,
  )
  const header = [
    `diff --git a/${escapedPath} b/${escapedPath}`,
    ...(status === 'added' ? ['new file mode 100644'] : []),
    ...(status === 'deleted' ? ['deleted file mode 100644'] : []),
    `--- ${status === 'added' ? '/dev/null' : `a/${escapedPath}`}`,
    `+++ ${status === 'deleted' ? '/dev/null' : `b/${escapedPath}`}`,
  ]
  if (!operations.length && ['added', 'deleted'].includes(status)) return `${header.slice(0, 2).join('\n')}\n`
  if (beforeText == null && afterText == null) {
    return `${header.join('\n')}\nBinary or large file changed (${status}).\n`
  }
  if (!operations) return `${header.join('\n')}\nBinary or large file changed (${status}).\n`
  const additions = operations.filter(item => item.kind === 'added').length
  const removals = operations.filter(item => item.kind === 'removed').length
  if (!additions && !removals) return `${header.join('\n')}\nFile content changed (${status}).\n`

  const changeIndexes = operations.flatMap((item, index) => (
    item.kind === 'equal' ? [] : [index]
  ))
  const ranges = []
  for (const index of changeIndexes) {
    const start = Math.max(0, index - 3)
    const end = Math.min(operations.length, index + 4)
    const previous = ranges.at(-1)
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end)
    else ranges.push({ start, end })
  }
  const hunks = []
  let oldLine = 1
  let newLine = 1
  let opIndex = 0
  for (const range of ranges) {
    while (opIndex < range.start) {
      if (operations[opIndex].kind !== 'added') oldLine += 1
      if (operations[opIndex].kind !== 'removed') newLine += 1
      opIndex += 1
    }
    const startOld = oldLine
    const startNew = newLine
    let oldCount = 0
    let newCount = 0
    const body = []
    while (opIndex < range.end) {
      const operation = operations[opIndex]
      if (operation.kind !== 'added') oldCount += 1
      if (operation.kind !== 'removed') newCount += 1
      const unterminated = operation.text.endsWith('\u0000')
      const text = unterminated ? operation.text.slice(0, -1) : operation.text
      body.push(`${operation.kind === 'added' ? '+' : operation.kind === 'removed' ? '-' : ' '}${text}`)
      if (unterminated) body.push('\\ No newline at end of file')
      if (operation.kind !== 'added') oldLine += 1
      if (operation.kind !== 'removed') newLine += 1
      opIndex += 1
    }
    const oldStart = oldCount ? startOld : Math.max(0, startOld - 1)
    const newStart = newCount ? startNew : Math.max(0, startNew - 1)
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${body.join('\n')}`)
  }
  return `${header.join('\n')}\n${hunks.join('\n')}\n`
}

function sameFile(before, after) {
  if (!before || !after) return before === after
  if (before.hash && after.hash) return before.hash === after.hash
  return before.signature === after.signature
}

async function captureWorkspaceChangeDescriptors(workdir, baseline, { signal } = {}) {
  if (signal?.aborted || !baseline?.complete) return []
  const current = await scanWorkspace(workdir, { signal, excludePaths: baseline.excludePaths })
  if (!current?.complete || current.root !== baseline.root) return []
  const changedPaths = new Set([...baseline.files.keys(), ...current.files.keys()])
  const allChanges = [...changedPaths].sort().filter(relativePath => (
    !sameFile(baseline.files.get(relativePath), current.files.get(relativePath))
  ))
  const patches = []
  let totalBytes = 0
  let omitted = Math.max(0, allChanges.length - MAX_CHANGED_FILES)
  for (const relativePath of allChanges.slice(0, MAX_CHANGED_FILES)) {
    if (signal?.aborted) return []
    const previous = baseline.files.get(relativePath)
    const next = current.files.get(relativePath)
    const status = !previous ? 'added' : (!next ? 'deleted' : 'modified')
    const patch = redactSecrets(patchForFile(
      relativePath,
      previous?.text ?? null,
      next?.text ?? null,
      status,
    ))
    const content = Buffer.from(patch, 'utf8')
    if (content.length > MAX_DIFF_BYTES_PER_FILE
        || totalBytes + content.length > MAX_TOTAL_DIFF_BYTES) {
      omitted += 1
      continue
    }
    totalBytes += content.length
    patches.push(patch)
  }
  if (!patches.length) return []
  if (omitted) patches.push(`# Veil omitted ${omitted} additional changed files.\n`)
  const content = Buffer.from(patches.join('\n'), 'utf8')
  return [{
    type: 'diff',
    name: 'workspace-changes.patch',
    mediaType: 'text/x-diff',
    content,
    contentHash: sha256(content),
  }]
}

module.exports = { captureWorkspaceChangeBaseline, captureWorkspaceChangeDescriptors }
