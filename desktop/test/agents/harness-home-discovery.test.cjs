const {test}=require('node:test')
const assert=require('node:assert/strict')
const {homeFromCommandLine}=require('../../src/agents/harness-web-sessions.cjs')
test('discovers Harness from its entry argument without swallowing the Node executable',()=>{
  for(const command of [
    'D:\\node.js\\node.exe E:\\DSH\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js web --port 18123',
    '"D:\\node.js\\node.exe" "E:\\DSH\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" web',
    'D:/node.js/node.exe E:/DSH/node_modules/@deepseek-ai/dsh/lib/bin.js web',
  ]) assert.equal(homeFromCommandLine(command),'E:\\DSH')
  assert.equal(homeFromCommandLine('"C:\\Program Files\\nodejs\\node.exe" "E:\\My Harness\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" web'),'E:\\My Harness')
  assert.throws(()=>homeFromCommandLine('node.exe unrelated.js --cwd E:\\DSH'),/LOCAL_HARNESS_UNAVAILABLE/)
  assert.throws(()=>homeFromCommandLine('node.exe relative/node_modules/@deepseek-ai/dsh/lib/bin.js'),/LOCAL_HARNESS_UNAVAILABLE/)
})
