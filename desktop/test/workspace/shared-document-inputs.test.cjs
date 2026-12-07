const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { prepareSharedDocuments, sharedDocumentPrompt } = require('../../src/workspace/shared-document-inputs.cjs')
function writeDocx(file, text) {
  execFileSync('python', ['-I', '-c', "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('word/document.xml','<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>'+sys.argv[2]+'</w:t></w:r></w:p></w:body></w:document>'); z.close()", file, text], {windowsHide:true})
}
test('fixed DOCX versions are shared, content-cached, durable and refreshed for dependent review', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-docx-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=path.join(root,'input.docx'), files=[{path:file,name:'input.docx'}]
  writeDocx(file,'Original version')
  const options={workdir:root,runKey:'first',files}
  const first=await prepareSharedDocuments(options)
  assert.ok(first.documents[0].content, 'local DOCX extraction must succeed')
  const content=doc=>JSON.parse(fs.readFileSync(path.join(root,doc.content),'utf8')).paragraphs[0].text
  assert.equal(content(first.documents[0]),'Original version')
  const [a,b]=await Promise.all(['parallel-a','parallel-b'].map(runKey=>prepareSharedDocuments({...options,runKey})))
  assert.equal(a.documents[0].copy,b.documents[0].copy)
  writeDocx(file,'Edited version')
  assert.equal(content((await prepareSharedDocuments(options)).documents[0]),'Original version')
  const next=await prepareSharedDocuments({...options,runKey:'after-writer'})
  assert.equal(content(next.documents[0]),'Edited version')
  assert.notEqual(next.documents[0].copy,first.documents[0].copy)
  assert.match(sharedDocumentPrompt(next,'检查字体',true),/format/)
  const projection=path.join(root,next.documents[0].content)
  fs.chmodSync(projection,0o600); fs.writeFileSync(projection,'{}')
  await assert.rejects(prepareSharedDocuments({...options,runKey:'after-writer'}),/LOCAL_INPUT_SNAPSHOT_UNAVAILABLE/)
})
test('missing historical documents do not block an unrelated task', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'veil-docx-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  assert.deepEqual((await prepareSharedDocuments({workdir:root,runKey:'missing',files:[{path:path.join(root,'gone.docx')}]})).documents,[])
})
