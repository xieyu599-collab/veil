const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { inspectDocument, MAX_TEXT_CHARS } = require('../../src/attachments/document-reader.cjs')
const { zip, pdf } = require('../support/document-fixtures.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-document-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return (name, data, mimeType = '') => {
    const filename = path.join(root, name); fs.writeFileSync(filename, data)
    return { id: name, name, path: filename, size: fs.statSync(filename).size, mimeType }
  }
}
test('reads code and Unicode text off-thread, bounds text, and invalidates modified cache', async t => {
  const write = fixture(t), file = write('code.py', 'print("你好")', 'text/plain')
  assert.equal((await inspectDocument(file)).text, 'print("你好")')
  fs.writeFileSync(file.path, 'print("世界🌏")'); file.size = fs.statSync(file.path).size
  assert.equal((await inspectDocument(file)).text, 'print("世界🌏")')
  const result = await inspectDocument(write('long.md', 'a'.repeat(MAX_TEXT_CHARS + 20)))
  assert.equal(result.status, 'ready'); assert.equal(result.truncated, true); assert.equal(result.text.length, MAX_TEXT_CHARS)
})
test('extracts actual PDF text and reports image-only pages as empty', async t => {
  const write = fixture(t)
  const result = await inspectDocument(write('report.pdf', pdf('Actual PDF reference')))
  assert.equal(result.status, 'ready'); assert.match(result.text, /Actual PDF reference/)
  assert.equal((await inspectDocument(write('scan.pdf', pdf()))).status, 'empty')
})
test('extracts DOCX paragraphs, XLSX shared/inline cells, and PPTX slides in numeric order', async t => {
  const write = fixture(t)
  const docx = zip({ 'word/document.xml': '<w:document xmlns:w="word"><w:body><w:p><w:r><w:t>你好 Word</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>' })
  const doc = await inspectDocument(write('report.docx', docx))
  assert.equal(doc.status, 'ready'); assert.match(doc.text, /你好 Word\nSecond paragraph/)
  const sheet = await inspectDocument(write('table.xlsx', zip({
    'xl/sharedStrings.xml': '<sst><si><t>Revenue</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c><c r="C1" t="inlineStr"><is><t>备注</t></is></c></row></sheetData></worksheet>',
  })))
  assert.equal(sheet.status, 'ready'); assert.match(sheet.text, /A1: Revenue\tB1: 42\tC1: 备注/)
  const slide = value => `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${value}</a:t></a:r></a:p></p:sld>`
  const slides = await inspectDocument(write('deck.pptx', zip({ 'ppt/slides/slide10.xml': slide('Last slide'), 'ppt/slides/slide2.xml': slide('First slide') })))
  assert.equal(slides.status, 'ready'); assert.ok(slides.text.indexOf('First slide') < slides.text.indexOf('Last slide'))
})
test('fails closed for corrupt Office/PDF, XML entities and altered metadata, without leaking paths', async t => {
  const write = fixture(t)
  for (const file of [write('broken.pdf', '%PDF-broken'), write('broken.docx', 'not zip'),
    write('entity.docx', zip({ 'word/document.xml': '<!DOCTYPE foo [<!ENTITY x SYSTEM "file:///private">]><p><t>&x;</t></p>' }))]) {
    const value = await inspectDocument(file)
    assert.equal(value.status, 'unavailable'); assert.equal(value.text, ''); assert.equal(JSON.stringify(value).includes(file.path), false)
  }
  const file = write('tampered.txt', 'original'); file.size++
  await assert.rejects(inspectDocument(file), /LOCAL_ATTACHMENT_TAMPERED/)
})
test('empty Office sheets and slides do not masquerade as extracted content', async t => {
  const write = fixture(t)
  const sheet = await inspectDocument(write('empty.xlsx', zip({ 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"/></row></sheetData></worksheet>' })))
  const slide = await inspectDocument(write('empty.pptx', zip({ 'ppt/slides/slide1.xml': '<sld><p><t/></p></sld>' })))
  assert.equal(sheet.status, 'empty'); assert.equal(sheet.text, '')
  assert.equal(slide.status, 'empty'); assert.equal(slide.text, '')
})
test('native formats stay file-only and cancelled readers stop waiting', async t => {
  const write = fixture(t)
  assert.equal((await inspectDocument(write('archive.zip', zip({ 'a.txt': 'hello' })))).status, 'native')
  const controller = new AbortController(), file = write('cancel.pdf', pdf('hello'))
  const result = inspectDocument(file, { signal: controller.signal }); controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal((await inspectDocument(file)).status, 'ready', 'another caller can finish shared work')
})
