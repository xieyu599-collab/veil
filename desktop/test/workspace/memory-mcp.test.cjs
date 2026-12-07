const test = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { spawnSync } = require('node:child_process')
const { search } = require('../../scripts/memory-mcp.cjs')
const { saveMemorySettings } = require('../../src/workspace/personal-memory.cjs')
test('MCP searches current disk history, respects exclusions and revocation, and exposes no write tools', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-memory-mcp-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = { storagePath: path.join(root, 'veil-workspace.json'), state: { version: 3,
    groups: [{ id: 'arm', name: 'Arm' }, { id: 'private', name: 'Private' }], messages: [
      { id: 'choice', groupId: 'arm', role: 'user', content: 'STM32 USB current decision' },
      { id: 'secret', groupId: 'private', role: 'user', content: 'STM32 PRIVATE-ONLY' },
    ] } }
  const save = enabled => saveMemorySettings(workspace, { enabled, summariesEnabled: false, model: '', excludedGroupIds: ['private'] })
  fs.writeFileSync(workspace.storagePath, JSON.stringify(workspace.state)); save(true)
  assert.equal(search(root, { query: 'STM32' }).results.length, 1)
  workspace.state.messages[0].content = 'RP2040 revised decision'
  fs.writeFileSync(workspace.storagePath, JSON.stringify(workspace.state))
  assert.equal(search(root, { query: 'STM32' }).results.length, 0)
  assert.equal(search(root, { query: 'RP2040' }).results[0].messageId, 'choice')
  assert.throws(() => search(root, { query: 'RP2040', path: 'C:/' }), /INVALID/)
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_memory', arguments: { query: 'RP2040' } } },
  ]
  const response = spawnSync(process.execPath, [path.resolve(__dirname, '../../scripts/memory-mcp.cjs'), '--data-dir', root],
    { input: messages.map(JSON.stringify).join('\n') + '\n', encoding: 'utf8', timeout: 10000 })
  assert.equal(response.status, 0)
  const rows = response.stdout.trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[1].result.tools.map(tool => tool.name), ['search_memory'])
  assert.match(rows[2].result.content[0].text, /RP2040 revised/)
  save(false)
  assert.throws(() => search(root, { query: 'RP2040' }), /DISABLED/)
  assert.doesNotMatch(JSON.stringify(workspace.state), /veil-history-context/)
})
