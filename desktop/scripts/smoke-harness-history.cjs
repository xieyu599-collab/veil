// Run with desktop/node_modules/electron/dist/electron.exe desktop/scripts/smoke-harness-history.cjs.
// All messages and HTTP responses are synthetic; no live Harness or model is contacted.
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { HarnessWebSessions } = require('../src/agents/harness-web-sessions.cjs')
const { HarnessNativeView } = require('../src/shell/harness-native-view.cjs')
const { LocalWorkspace } = require('../src/workspace/local-workspace.cjs')
const { searchHistory } = require('../src/workspace/history-memory.cjs')
const { saveMemorySettings } = require('../src/workspace/personal-memory.cjs')
const { HarnessHistorySync } = require('../src/agents/harness-history-sync.cjs')
const { workspaceToRecords } = require('../src/workspace/memory-records.cjs')

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-harness-electron-'))
app.setPath('userData', path.join(directory, 'profile'))
app.commandLine.appendSwitch('disable-gpu')
const sessionId = 'a5076fe4-f75b-402b-a39c-d1e43a5ad47f'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check) {
  const deadline = Date.now() + 15000
  while (!check()) { if (Date.now() > deadline) throw Error('SMOKE_TIMEOUT'); await pause(50) }
}

app.whenReady().then(async () => {
  let win, native, background
  try {
    const delivered = []
    const workspace = new LocalWorkspace({ storagePath: path.join(directory, 'workspace.json'),
      detectAgents: async () => ['codex', 'deepseek-harness'].map(kind => ({ kind, name: 'Synthetic ' + kind, executable: 'synthetic', version: '1' })),
      credentialState: async () => ({ state: 'ready', source: 'synthetic' }),
      runAgent: async (_agent, prompt) => { delivered.push(prompt); return { text: 'Synthetic reply', outcome: 'completed' } },
      naturalAgentResponses: false, defaultYolo: false })
    await workspace.refreshAgents()
    const events = [{ seq: 0, time: Date.now(), type: 'user/message', surfaceOp: 'append',
      data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '机械臂使用什么控制器？' }] } }]
    let pageReads = 0
    const harness = new HarnessWebSessions({ storagePath: path.join(directory, 'links.json'), getWorkspace: () => workspace,
      releaseSession: () => { throw Error('MUST_NOT_RELEASE_NATIVE_OWNER') },
      readWorkspaceIndex: () => ({ global: { workspaceIds: ['synthetic'] },
        tables: { workspaces: { synthetic: { path: directory, sessionIds: [sessionId] } } } }) })
    harness.browserCookie = async () => 'synthetic=test'
    harness.rpc = async (method) => {
      if (method === 'list') return { items: [{ sessionId, cwd: directory, running: false,
        projections: { values: { title: 'Synthetic Harness / 虚构会话' } } }] }
      if (method === 'projections') return { kind: 'sequenced', asOfSeq: events.at(-1).seq, values: {} }
      if (method === 'page') { pageReads++; return { records: events.map(event => ({ event })), hasMore: false } }
      throw Error('UNEXPECTED_NATIVE_MUTATION_' + method)
    }
    const isolated = session.fromPartition('persist:harness-native-workspace')
    await isolated.protocol.handle('http', request => {
      assert.equal(new URL(request.url).origin, 'http://127.0.0.1:18123')
      return new Response('<!doctype html><meta charset="utf-8"><title>Veil synthetic Harness</title><style>body{background:#181818;color:#eee;font:22px sans-serif;padding:36px}</style><h1>Harness history sync / 历史同步</h1><p>仅使用虚构数据 · Synthetic data only</p>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } })
    })
    win = new BrowserWindow({ width: 900, height: 620, show: true, webPreferences: { sandbox: true } })
    await win.loadURL('data:text/html,<title>Veil Harness sync smoke</title>')
    native = new HarnessNativeView({ WebContentsView: require('electron').WebContentsView,
      getWindow: () => win, getHarness: () => harness, launcher: { ensure: async () => {} } })
    assert.deepEqual(await native.show({ x: 0, y: 0, width: 900, height: 580 }), { ready: true })
    await until(() => workspace.state.messages.length === 1)
    events.push({ seq: 1, time: Date.now(), type: 'assistant/message', surfaceOp: 'append', data: { message: { content: [
      { type: 'reasoning', text: 'SYNTHETIC_PRIVATE_REASONING' },
      { type: 'text', text: '机械臂当前确定使用 STM32，并通过 USB 串口通信。' },
    ] } } })
    // Wait for the real five-second timer, rather than invoking the service manually.
    await until(() => workspace.state.messages.some(message => message.content.includes('STM32')))
    const source = workspace.state.groups.find(group => group.harnessSessionId === sessionId)
    assert.ok(source)
    assert.equal(source.allowWrite, false)
    assert.equal(searchHistory(workspace, { groupIds: [source.id], query: 'STM32' }).length, 1)
    const archive = workspaceToRecords(workspace.state, { instanceId: 'electron-smoke', groupIds: [source.id] })
    assert.equal(archive.length, 2)
    assert.doesNotMatch(JSON.stringify(archive), /SYNTHETIC_PRIVATE_REASONING/)
    const destination = workspace.createGroup({ name: 'Synthetic destination', conversationType: 'direct', directAgentKind: 'codex', agentKinds: ['codex'] })
    saveMemorySettings(workspace, { enabled: true, summariesEnabled: false, model: '', excludedGroupIds: [] })
    await workspace.sendMessage({ groupId: destination.id, text: 'STM32 控制器怎么连接？', targetKinds: ['codex'], mode: 'manual' })
    assert.equal(delivered.length, 1)
    assert.match(delivered[0], /STM32，并通过 USB 串口通信/)
    assert.match(delivered[0], /veil-history-context/)
    assert.ok(JSON.parse(fs.readFileSync(workspace.storagePath, 'utf8')).messages.some(message => message.content.includes('STM32')))
    let screenshotSaved = false
    try {
      fs.writeFileSync(path.join(directory, 'native-page.png'), (await native.view.webContents.capturePage()).toPNG())
      screenshotSaved = true
    } catch { /* Some Windows Viz configurations cannot capture an embedded view. Functional assertions still run. */ }
    native.hide()
    await native.syncHistory()
    const reads = pageReads
    await pause(5200)
    assert.equal(pageReads, reads, 'leaving the native page stops polling')
    // The global collector does not depend on the native page remaining open.
    background = new HarnessHistorySync({ sync: () => harness.syncNativeHistory(),
      enabled: () => require('../src/workspace/personal-memory.cjs').readMemorySettings(workspace).enabled,
      intervalMs: 1000 })
    events.push({ seq: 2, time: Date.now(), type: 'assistant/message', surfaceOp: 'append',
      data: { message: { content: [{ type: 'text', text: 'SYNTHETIC_BACKGROUND_RECALL：离开原生页面后继续采集。' }] } } })
    background.start()
    await until(() => workspace.state.messages.some(message => message.content.includes('SYNTHETIC_BACKGROUND_RECALL')))
    assert.equal(native.attached, false)
    assert.equal(searchHistory(workspace, { groupIds: [source.id], query: 'SYNTHETIC_BACKGROUND_RECALL' }).length, 1)
    saveMemorySettings(workspace, { enabled: false, summariesEnabled: false, model: '', excludedGroupIds: [] })
    events.push({ seq: 3, time: Date.now(), type: 'assistant/message', surfaceOp: 'append',
      data: { message: { content: [{ type: 'text', text: 'SYNTHETIC_DISABLED_MUST_NOT_COLLECT' }] } } })
    await pause(1500)
    assert.equal(workspace.state.messages.some(message => message.content.includes('SYNTHETIC_DISABLED_MUST_NOT_COLLECT')), false)
    background.close()
    const result = { status: 'ok', electron: process.versions.electron, nativeMessages: archive.length,
      searchable: true, authorizedDelivery: true, pollingStopped: true, backgroundCollected: true, backgroundDisabled: true, screenshotSaved, directory }
    fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
  } catch (error) {
    console.error(error.stack)
    process.exitCode = 1
  } finally {
    background?.close()
    native?.stopHistorySync()
    win?.destroy()
    app.exit(process.exitCode || 0)
  }
})
