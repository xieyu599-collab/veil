// Electron integration test with an isolated Veil profile. --live uses the user's
// native Harness model for two synthetic, read-only turns; it never imports private history.
const { app, BrowserWindow, ipcMain, session, WebContentsView } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const codeRoot = process.env.VEIL_SMOKE_CODE_ROOT || path.resolve(__dirname, '..')
const { LocalWorkspace } = require(path.join(codeRoot, 'src/workspace/local-workspace.cjs'))
const { HarnessWebSessions } = require(path.join(codeRoot, 'src/agents/harness-web-sessions.cjs'))
const { HarnessNativeLauncher } = require(path.join(codeRoot, 'src/shell/harness-native-launch.cjs'))
const { HarnessNativeView } = require(path.join(codeRoot, 'src/shell/harness-native-view.cjs'))
const { saveMemorySettings } = require(path.join(codeRoot, 'src/workspace/personal-memory.cjs'))
const { getHistorySettings } = require(path.join(codeRoot, 'src/workspace/history-settings.cjs'))
const { searchHistory } = require(path.join(codeRoot, 'src/workspace/history-memory.cjs'))
const { registerDesktopIpc } = require(path.join(codeRoot, 'src/shell/main-ipc.cjs'))
const directory = fs.mkdtempSync('E:/Veil-build-cache/harness-unified-smoke-')
const live = process.argv.includes('--live')
app.setPath('userData', path.join(directory, 'profile'))
app.commandLine.appendSwitch('disable-gpu')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (!(await check())) { if (Date.now() > deadline) throw Error('SMOKE_TIMEOUT'); await pause(100) }
}
app.whenReady().then(async () => {
  let win, native, workspace, transport
  const errors = [], dispatches = [], methods = [], heldFolderReads = []
  let delayFolderReads = false
  try {
    let harness
    workspace = new LocalWorkspace({ storagePath: path.join(directory, 'workspace.json'),
      detectAgents: async () => ['codex', 'deepseek-harness'].map(kind => ({ kind, name: kind, executable: 'synthetic', version: '1' })),
      credentialState: async () => ({ state: 'ready', source: 'native-credential' }), naturalAgentResponses: false, defaultYolo: false,
      runAgent: async (agent, prompt, workdir, options) => {
        if (live) {
          await new HarnessNativeLauncher().ensure()
          await harness.ensureGroupSession(options.modelGroupId, { signal: options.signal })
          return harness.run(agent, prompt, workdir, options)
        }
        // The native transport sends the current stored user turn, while the CLI
        // prompt also contains earlier turns. Match the native boundary here.
        const current = workspace.state.messages.findLast(row => row.groupId === options.modelGroupId && row.role === 'user').content
        dispatches.push(current)
        await pause(600)
        return { text: current.includes('CHECK-47') ? 'CHECK-47' : 'CHECK-32', outcome: 'completed' }
      } })
    harness = new HarnessWebSessions({ storagePath: path.join(directory, 'links.json'), getWorkspace: () => workspace })
    const rpc = harness.rpc.bind(harness)
    if (live) harness.rpc = async (method, request, options) => {
      methods.push(method)
      if (method === 'prompt') dispatches.push(request.content[0].text)
      return rpc(method, request, options)
    }
    await workspace.refreshAgents()
    const source = workspace.createGroup({ name: 'Synthetic source', conversationType: 'direct', directAgentKind: 'codex', workdir: directory })
    const target = workspace.createGroup({ name: 'Synthetic Harness', conversationType: 'direct', directAgentKind: 'deepseek-harness', workdir: directory })
    const fact = workspace.addMessage(source.id, 'user', 'VEILMEM7421 项目的校验标签确定为 CHECK-32。')
    saveMemorySettings(workspace, { enabled: true, summariesEnabled: false, model: '', excludedGroupIds: [] })
    const sendHandlers = new Map()
    let ready = false
    registerDesktopIpc({ registerTrustedHandle: (name, handler) => sendHandlers.set(name, handler),
      getWorkspace: () => workspace,
      getHarnessSessions: () => live ? harness : { linked: id => id === target.id,
        refresh: async () => { assert.equal(ready, true); return { linked: true, running: false } } },
      normalizeWorkspaceProtocol: input => input,
      ensureHarnessReady: async () => { if (live) await new HarnessNativeLauncher().ensure(); ready = true },
    })
    // The native-view layout uses a synthetic page in this test's Chromium partition.
    // Node's real Harness RPC (live mode) is unaffected by this protocol handler.
    await session.fromPartition('persist:harness-native-workspace').protocol.handle('http', () => new Response(
      '<!doctype html><meta charset="utf-8"><style>body{background:#181818;color:white;font:24px sans-serif}</style><p>Synthetic native workspace</p>',
      { headers: { 'content-type': 'text/html' } }))
    const preload = path.join(directory, 'preload.cjs')
    fs.writeFileSync(preload, `const {contextBridge,ipcRenderer}=require('electron');
      const call=(action,...args)=>ipcRenderer.invoke('smoke',action,...args);
      const listen=name=>callback=>{const fn=(_event,value)=>callback(value);ipcRenderer.on(name,fn);return()=>ipcRenderer.removeListener(name,fn)};
      contextBridge.exposeInMainWorld('veilDesktop',{platform:'win32',
        localWorkspace:{get:()=>call('get'),refreshAgents:()=>call('get'),defaultDirectory:()=>call('directory'),
          conversationFolders:{get:()=>call('folders-get'),save:input=>call('folders-save',input),remove:id=>call('folders-remove',id),move:input=>call('folders-move',input)},
          send:input=>call('send',input),getHistorySettings:id=>call('history',id),searchHistory:input=>call('search-history',input),
          onChanged:listen('changed'),onRunEvent:listen('run-event'),onRunFinished:listen('run-finished'),onOpenGroup:listen('open-group')},
        agentInstaller:{state:()=>call('installer'),catalog:()=>call('catalog'),skills:()=>Promise.resolve({skills:[]}),onChanged:()=>()=>{}},
        harnessSessions:{refresh:id=>call('refresh',id),list:()=>Promise.resolve([]),
          showNative:rect=>call('show',rect),hideNative:()=>call('hide'),resizeNative:rect=>call('resize',rect),suspendNative:()=>call('suspend')}
      });`)
    win = new BrowserWindow({ width: 1180, height: 850, show: false, webPreferences: { preload, sandbox: true, backgroundThrottling: false } })
    native = new HarnessNativeView({ WebContentsView, getWindow: () => win,
      getHarness: () => ({ browserCookie: async () => 'synthetic=test' }), launcher: { ensure: async () => {} } })
    ipcMain.handle('smoke', async (event, action, ...args) => {
      assert.equal(event.sender, win.webContents)
      switch (action) {
        case 'get': return workspace.snapshot()
        case 'directory': return directory
        case 'send': return sendHandlers.get('local-workspace:send')(args[0])
        case 'folders-get':
          if (delayFolderReads) return new Promise(resolve => heldFolderReads.push(() => resolve(sendHandlers.get('local-workspace:folders-get')())))
          return sendHandlers.get('local-workspace:folders-get')()
        case 'folders-save': case 'folders-remove': case 'folders-move':
          return sendHandlers.get('local-workspace:' + action)(...args)
        case 'history': return getHistorySettings(workspace, args[0])
        case 'search-history': return searchHistory(workspace, args[0])
        case 'installer': return { phase: 'idle', taskId: '', errorCode: '', canCancel: false }
        case 'catalog': return { platform: 'win32', agents: workspace.snapshot().agents.map(agent => ({ kind: agent.kind, installed: true, installSupported: true })) }
        case 'refresh': return { linked: Boolean(harness.links[args[0]]), running: false }
        case 'show': return native.show(args[0])
        case 'hide': return native.hide()
        case 'resize': return native.resize(args[0])
        case 'suspend': return native.suspend()
        default: throw Error('UNEXPECTED_SMOKE_ACTION')
      }
    })
    transport = require(path.join(codeRoot, 'src/shell/workspace-snapshot-transport.cjs')).createSnapshotTransport(value => {
      if (!win.isDestroyed()) win.webContents.send('changed', value)
    })
    for (const event of ['changed', 'run-event', 'run-finished']) workspace.on(event, value => {
      if (event === 'changed') transport.push(value)
      else if (!win.isDestroyed()) win.webContents.send(event, value)
    })
    win.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message.slice(0, 300)) })
    const frontend = process.env.VEIL_SMOKE_FRONTEND || path.resolve(__dirname, '../../frontend/dist/index.html')
    await win.loadFile(frontend)
    const js = code => win.webContents.executeJavaScript(code, true)
    await until(() => js(`Boolean(document.querySelector('.sidebar-agent-main')) && !document.querySelector('.sidebar').inert`))
    await js(`document.querySelectorAll('.sidebar-agent-main[aria-expanded="false"]').forEach(button=>button.click())`)
    await until(() => js(`Boolean([...document.querySelectorAll('.direct-session-open')].find(b=>b.textContent.includes('Synthetic Harness')))`))
    await js(`[...document.querySelectorAll('.direct-session-open')].find(b=>b.textContent.includes('Synthetic Harness')).click()`)
    await until(() => native.attached)
    assert.equal(await js(`Boolean(document.querySelector('.composer-box'))`), false, 'native workspace opens by default')
    await js(`document.querySelector('.harness-view-toggle').click()`)
    await until(() => js(`Boolean(document.querySelector('.composer-box textarea'))`))
    assert.equal(await js(`document.querySelector('.composer-box textarea').hasAttribute('placeholder')`), false)
    assert.ok(await js(`document.querySelector('.composer-box textarea').getAttribute('aria-label')`))
    assert.equal(await js(`Boolean(document.querySelector('.conversation-permissions .quiet-select'))`), true)
    const fill = text => js(`(()=>{const t=document.querySelector('.composer-box textarea');t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await fill('Draft preserved')
    await js(`document.querySelector('.harness-view-toggle').click()`)
    await until(() => native.attached)
    assert.ok(native.view.getBounds().height > 200)
    assert.equal(await js(`Boolean(document.querySelector('.composer-box'))`), false)
    await js(`document.querySelector('.harness-view-toggle').click()`)
    await until(() => js(`Boolean(document.querySelector('.composer-box textarea'))`))
    assert.equal(await js(`document.querySelector('.composer-box textarea').value`), 'Draft preserved')
    // Exercise actual folder IPC through the Vue sidebar, with synthetic data.
    await js(`document.querySelectorAll('.folder-create')[1].click()`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-dialog input'))`))
    await js(`(()=>{const input=document.querySelector('.conversation-folder-dialog input');input.value='Smoke folder';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.conversation-folder-dialog').requestSubmit()})()`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-toggle'))`))
    const getFolders = () => sendHandlers.get('local-workspace:folders-get')()
    const folderId = getFolders().folders[0].id
    await js(`[...document.querySelectorAll('.direct-session-open')].find(b=>b.textContent.includes('Synthetic Harness')).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:190,clientY:350,button:2}))`)
    await until(() => js(`document.querySelectorAll('.agent-consultation-menu button').length===2`))
    await js(`document.querySelectorAll('.agent-consultation-menu button')[1].click()`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-dialog select'))`))
    await js(`(()=>{const select=document.querySelector('.conversation-folder-dialog select');select.value=${JSON.stringify(folderId)};select.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('.conversation-folder-dialog').requestSubmit()})()`)
    await until(() => getFolders().assignments[target.id] === folderId)
    await until(() => js(`document.querySelectorAll('.folder-child').length===1`))
    await js(`document.querySelector('.folder-rename').click()`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-dialog input'))`))
    await js(`(()=>{const input=document.querySelector('.conversation-folder-dialog input');input.value='Renamed folder';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.conversation-folder-dialog').requestSubmit()})()`)
    await until(() => getFolders().folders[0].name === 'Renamed folder')
    await js(`document.querySelector('.conversation-folder-toggle').click()`)
    await until(() => getFolders().folders[0].collapsed)
    const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload()
    await reloaded
    await until(() => js(`Boolean(document.querySelector('.sidebar-agent-main')) && !document.querySelector('.sidebar').inert`))
    await js(`document.querySelectorAll('.sidebar-agent-main[aria-expanded="false"]').forEach(button=>button.click())`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-toggle'))`))
    assert.equal(await js(`document.querySelector('.conversation-folder-toggle').getAttribute('aria-expanded')`), 'false')
    await js(`document.querySelector('.conversation-folder-toggle').click()`)
    await until(() => js(`document.querySelectorAll('.folder-child').length===1`))
    win.showInactive()
    await pause(600)
    const point = await js(`(()=>{const b=[...document.querySelectorAll('.direct-session-open')].find(b=>b.textContent.includes('Synthetic Harness'));const r=b.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),inert:!!b.closest('[inert]'),width:r.width,height:r.height}})()`)
    fs.writeFileSync(path.join(directory, 'selection-debug.json'), JSON.stringify(point))
    win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
    await until(() => js(`Boolean(document.querySelector('.harness-view-toggle'))`))
    await pause(300)
    fs.writeFileSync(path.join(directory, 'conversation-folders.png'), (await win.webContents.capturePage()).toPNG())
    // A selection can arrive before the asynchronous classification read.
    // It must reveal the selected chat without preventing later manual collapse.
    await js(`document.querySelector('.conversation-folder-toggle').click()`)
    await until(() => getFolders().folders[0].collapsed)
    delayFolderReads = true
    const lateReload = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload(); await lateReload
    await until(() => heldFolderReads.length > 0)
    await until(() => js(`Boolean(document.querySelector('.sidebar-agent-main')) && !document.querySelector('.sidebar').inert`))
    win.webContents.send('open-group', { groupId: target.id })
    await until(() => js(`Boolean(document.querySelector('.harness-view-toggle'))`))
    delayFolderReads = false
    heldFolderReads.splice(0).forEach(release => release())
    await until(() => !getFolders().folders[0].collapsed)
    await until(() => js(`document.querySelectorAll('.folder-child').length===1`))
    await js(`document.querySelector('.folder-remove').click()`)
    await until(() => js(`Boolean(document.querySelector('.conversation-folder-dialog'))`))
    await js(`document.querySelector('.conversation-folder-dialog').requestSubmit()`)
    await until(() => getFolders().folders.length === 0)
    assert.equal(workspace.state.groups.length, 2)
    assert.equal(workspace.state.messages.length, 1)
    assert.deepEqual(getFolders().assignments, {})
    await until(() => js(`!document.querySelector('.conversation-folder-dialog')`))
    await until(() => native.attached)
    if (native.attached) {
      await js(`document.querySelector('.harness-view-toggle').click()`)
      await until(() => js(`Boolean(document.querySelector('.composer-box textarea'))`))
    }
    const send = async text => {
      const previous = dispatches.length
      await fill(text)
      await js(`document.querySelector('.send-button').click()`)
      await until(() => dispatches.length > previous, live ? 120000 : 20000)
      await until(() => js(`document.querySelector('.harness-view-toggle').disabled`))
      assert.equal(await js(`document.querySelector('.harness-view-toggle').disabled`), true)
      assert.equal(await js(`Boolean(document.querySelector('.conversation-progress'))`), false, 'direct chats use reply-local status only')
      await until(() => workspace.state.messages.filter(row => row.groupId === target.id && row.role === 'agent' && row.content).length > previous, live ? 180000 : 20000)
      await until(() => js(`!document.querySelector('.harness-view-toggle').disabled`))
    }
    await send('VEILMEM7421 项目的校验标签是什么？只依据本次附带历史回答标签和 messageId，不要调用工具。以后我说“接着做”也按最新附带历史更新回答。')
    assert.ok(dispatches[0].includes(fact.id))
    assert.match(dispatches[0], /<veil-history-context>/)
    assert.match(dispatches[0], /CHECK-32/)
    workspace.conversations.commit(() => { fact.content = 'VEILMEM7421 项目的校验标签现改为 CHECK-47。' })
    await send('接着做')
    assert.ok(dispatches[1].includes(fact.id))
    assert.match(dispatches[1], /CHECK-47/)
    assert.doesNotMatch(dispatches[1], /CHECK-32/)
    const replies = workspace.state.messages.filter(row => row.groupId === target.id && row.role === 'agent')
    assert.match(replies[0].content, /CHECK-32/)
    assert.match(replies.at(-1).content, /CHECK-47/)
    if (!live) {
      await js(`document.querySelector('.history-memory').open=true;document.querySelector('.history-skip-once').click()`)
      await send('VEILMEM7421 本次检查不附带历史。')
      assert.doesNotMatch(dispatches[2], /<veil-history-context>/)
      assert.equal(await js(`document.querySelector('.history-skip-once').checked`), false)
      await send('VEILMEM7421 项目的校验标签是什么？')
      assert.match(dispatches[3], /CHECK-47/)
      assert.match(dispatches[3], /<veil-history-context>/)
    }
    if (live) {
      assert.equal(methods.filter(method => method === 'create').length, 1)
      assert.equal(methods.includes('selectModel'), false)
    }
    if (!live) {
      workspace.addMessage(source.id, 'agent', '已确认最新校验标签为 CHECK-47。')
      await send('我和 Codex 聊了什么？VEILMEM7421 它是怎么回复的？')
      assert.match(dispatches[4], /"role":"agent"/)
      assert.match(dispatches[4], /已确认最新校验标签/)
      assert.match(dispatches[4], /"sourceAgent":"codex"/)
      assert.equal(await js(`document.querySelector('.message-list').textContent.includes('<veil-history-context>')`), false)
      workspace.addMessage(source.id, 'agent', 'Synthetic paginated context. '.repeat(400) + ' PAGED_MEMORY_END_7421')
      const memory = require(path.join(codeRoot, 'src/workspace/conversation-memory-tools.cjs')).createConversationMemoryTools(workspace, target.id)
      const found = await memory.call('veil_search_conversations', { query: 'codex' })
      const conversation = found.conversations[0].conversation
      let cursor = '', recalled = '', pages = 0
      do {
        const page = await memory.call('veil_read_conversation', { conversation, cursor })
        recalled += page.messages.map(m => m.text).join('')
        cursor = page.nextCursor; pages++
      } while (cursor)
      assert.ok(pages > 1)
      assert.match(recalled, /PAGED_MEMORY_END_7421/)
    }
    win.setSize(820, 820)
    await pause(500)
    assert.equal(await js(`(()=>{const b=document.querySelector('.harness-view-toggle').getBoundingClientRect();return b.width>0&&b.right<=innerWidth})()`), true)
    assert.equal(await js(`(()=>{const b=document.querySelector('.conversation-title-block').getBoundingClientRect();return b.width>=150})()`), true)
    fs.writeFileSync(path.join(directory, 'unified-chat.png'), (await win.webContents.capturePage()).toPNG())
    const result = { status: 'ok', live, electron: process.versions.electron, turns: dispatches.length,
      sourceCitation: true, updatedRecall: true, defaultNative: true, nativeSwitch: true, draftPreserved: true,
      narrowLayout: true, folderCreateMoveRename: true, folderCollapseReload: true, delayedFolderSelection: true, folderDeletionPreservesHistory: true, errors, directory }
    fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
  } catch (error) {
    try { if (win && !win.isDestroyed()) fs.writeFileSync(path.join(directory, 'failure.png'), (await win.webContents.capturePage()).toPNG()) } catch {}
    console.error(error.stack)
    console.error(JSON.stringify({ directory, rendererErrors: errors }))
    process.exitCode = 1
  } finally {
    await transport?.close()
    await workspace?.stopAll()
    native?.stopHistorySync()
    win?.destroy()
    app.exit(process.exitCode || 0)
  }
})
