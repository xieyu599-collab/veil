const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { file, maxChars } = workerData
let text = '', truncated = false, units = 0, hasContent = false
function append(value) {
  const remaining = maxChars - text.length
  const clean = String(value || '').replace(/\0/g, '').replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  if (clean.length > remaining) truncated = true
  if (remaining > 0) text += clean.slice(0, remaining)
}
function xmlText(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid XML')
  const { XMLParser } = require('fast-xml-parser')
  const parsed = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false,
    trimValues: false, processEntities: true, ignoreDeclaration: true }).parse(xml)
  return parsed
}
function values(node, tag) {
  if (!node || typeof node !== 'object') return []
  const found = []
  for (const [key, value] of Object.entries(node)) {
    if (key === tag) found.push(...(Array.isArray(value) ? value : [value]))
    else if (!key.startsWith('@_')) for (const item of Array.isArray(value) ? value : [value]) found.push(...values(item, tag))
  }
  return found
}
function content(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  return Object.entries(node).filter(([key]) => !key.startsWith('@_')).map(([, value]) =>
    (Array.isArray(value) ? value : [value]).map(content).join('')).join('')
}
async function office(extension) {
  const yauzl = require('yauzl')
  const selected = new Map()
  let total = 0, entries = 0
  await new Promise((resolve, reject) => {
    yauzl.open(file.path, { lazyEntries: true, validateEntrySizes: true, autoClose: true }, (error, zip) => {
      if (error) return reject(error)
      let done = false
      const fail = error => { if (done) return; done = true; zip.close(); reject(error) }
      zip.on('error', fail); zip.on('end', () => { if (!done) { done = true; resolve() } })
      zip.on('entry', entry => {
        if (++entries > 10000) return fail(new Error('Archive limit'))
        const match = extension === 'docx' ? /^word\/(document|footnotes|endnotes)\.xml$/.test(entry.fileName)
          : extension === 'pptx' ? /^ppt\/slides\/slide\d+\.xml$/.test(entry.fileName)
          : /^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/.test(entry.fileName)
        if (!match) return zip.readEntry()
        if (entry.uncompressedSize > 8 * 1024 * 1024 || (total += entry.uncompressedSize) > 24 * 1024 * 1024) return fail(new Error('Document limit'))
        zip.openReadStream(entry, (error, stream) => {
          if (error) return fail(error)
          const chunks = []; let length = 0
          stream.on('data', chunk => {
            length += chunk.length
            if (length > entry.uncompressedSize || length > 8 * 1024 * 1024) { stream.destroy(); fail(new Error('Document limit')); return }
            chunks.push(chunk)
          })
          stream.on('error', fail)
          stream.on('end', () => { if (done) return; selected.set(entry.fileName, Buffer.concat(chunks).toString('utf8')); zip.readEntry() })
        })
      })
      zip.readEntry()
    })
  })
  if (extension === 'xlsx') {
    const shared = values(xmlText(selected.get('xl/sharedStrings.xml') || '<sst/>'), 'si').map(content)
    for (const [name, xml] of [...selected].filter(([name]) => /^xl\/worksheets\//.test(name)).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
      units++
      let labeled = false
      for (const row of values(xmlText(xml), 'row')) {
        const cells = (Array.isArray(row.c) ? row.c : row.c ? [row.c] : []).map(cell => {
          const value = content(cell.v)
          const label = cell['@_r'] ? `${cell['@_r']}: ` : ''
          const resolved = cell['@_t'] === 's' ? shared[Number(value)] || '' : cell['@_t'] === 'inlineStr' ? content(cell.is) : value
          if (resolved.trim()) hasContent = true
          return resolved.trim() ? label + resolved : ''
        })
        if (cells.some(Boolean)) {
          if (!labeled) { append(`\n[Sheet ${units}]\n`); labeled = true }
          append(cells.join('\t') + '\n')
        }
        if (truncated) break
      }
      if (truncated) break
    }
  } else {
    const order = name => name === 'word/document.xml' ? 0 : name === 'word/footnotes.xml' ? 1 : 2
    for (const [name, xml] of [...selected].sort(([a], [b]) => extension === 'docx' ? order(a) - order(b) : a.localeCompare(b, undefined, { numeric: true }))) {
      if (extension === 'pptx') units++
      let labeled = false
      for (const paragraph of values(xmlText(xml), 'p')) {
        const value = values(paragraph, 't').map(content).join('')
        if (value.trim()) {
          hasContent = true
          if (extension === 'pptx' && !labeled) { append(`\n[Slide ${units}]\n`); labeled = true }
        }
        append(value + '\n')
        if (truncated) break
      }
      if (truncated) break
    }
  }
}
async function pdf() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file.path)), useSystemFonts: false,
    isEvalSupported: false, useWorkerFetch: false, disableFontFace: true, verbosity: 0 })
  let document
  try {
    document = await task.promise
    for (let i = 1; i <= Math.min(document.numPages, 100); i++) {
      const page = await document.getPage(i), value = await page.getTextContent()
      const pageText = value.items.map(item => item.str ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
      // Page labels alone must not make a scanned PDF look readable.
      if (pageText) append(`\n[Page ${i}]\n${pageText}\n`)
      units = i; page.cleanup()
      if (truncated) break
    }
    if (units < document.numPages) truncated = true
  } finally { await task.destroy() }
}
;(async () => {
  const stat = fs.lstatSync(file.path)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.size || stat.size > 32 * 1024 * 1024) throw new Error('Invalid document')
  const extension = path.extname(file.name || '').slice(1).toLowerCase()
  if (extension === 'pdf') await pdf()
  else if (['docx', 'xlsx', 'pptx'].includes(extension)) { await office(extension); if (!hasContent) text = '' }
  else append(fs.readFileSync(file.path, 'utf8'))
  parentPort.postMessage({ status: text.trim() ? 'ready' : 'empty', text: text.trim(), truncated, units })
})().catch(error => parentPort.postMessage({ status: error?.name === 'PasswordException' ? 'password' : 'unavailable', text: '', truncated: false }))
