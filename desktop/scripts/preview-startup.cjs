// Independent visual preview: never imports production main/preload or Agent services.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { pathToFileURL } = require('node:url')

if (!process.versions.electron) {
  ;(async () => {
    const frontend = path.resolve(__dirname, '../../frontend')
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-startup-preview-'))
    const { build } = await import(pathToFileURL(path.join(frontend, 'node_modules/vite/dist/node/index.js')).href)
    await build({
      configFile: false, root: frontend, base: './', publicDir: false,
      build: { outDir: path.join(folder, 'bundle'), emptyOutDir: true,
        rolldownOptions: { input: path.join(frontend, 'preview/startup/index.html') } },
    })
    const page = path.join(folder, 'bundle/preview/startup/index.html')
    if (!fs.existsSync(page)) throw new Error('Preview entry was not built')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const { spawn } = require('node:child_process')
    const check = process.argv.includes('--check')
    const child = spawn(require('electron'), [__filename, `--preview-page=${page}`, `--preview-profile=${path.join(folder, 'profile')}`, ...(check ? ['--check'] : [])], {
      env, detached: !check, stdio: check ? 'inherit' : 'ignore', windowsHide: false,
    })
    child.once('error', error => { console.error(error); process.exitCode = 1 })
    if (check) child.once('exit', code => { process.exitCode = code ?? 1 })
    else { child.unref(); console.log('Startup preview opened in a separate window.') }
  })().catch(error => { console.error(error); process.exitCode = 1 })
} else {
  const { app, BrowserWindow, screen, session } = require('electron')
  const arg = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3)
  const page = arg('preview-page'), profile = arg('preview-profile')
  let previewWindow
  if (!page || !profile) throw new Error('Preview requires an isolated page and profile')
  app.setPath('userData', profile)
  app.setName('co-worker Startup Preview')
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !['file:', 'data:', 'blob:'].some(protocol => details.url.startsWith(protocol)) })
    })
    const area = screen.getPrimaryDisplay().workAreaSize
    const window = new BrowserWindow({
      width: Math.min(1440, area.width - 40), height: Math.min(980, area.height - 40),
      minWidth: 680, minHeight: 540, show: false, backgroundColor: '#151515',
      title: 'co-worker · 启动预览', autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    })
    previewWindow = window
    window.once('closed', () => { previewWindow = null })
    window.setMenuBarVisibility(false)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    const errors = []
    window.webContents.on('console-message', details => { if (details.level === 'error') errors.push(details.message) })
    window.webContents.on('render-process-gone', (_event, details) => { errors.push(details.reason) })
    window.once('ready-to-show', () => { window.show(); window.focus() })
    await window.loadFile(page)
    if (!window.isVisible()) window.show()
    window.focus()
    fs.writeFileSync(path.join(path.dirname(profile), 'window.json'), JSON.stringify({
      pid: process.pid, visible: window.isVisible(), title: window.getTitle(),
    }))
    if (process.argv.includes('--check')) {
      try {
        const result = await require('./preview-startup-check.cjs')(window, path.dirname(profile))
        if (errors.length) throw new Error(errors.join('\n'))
        console.log(JSON.stringify(result, null, 2))
        app.exit(0)
      } catch (error) { console.error(error); app.exit(1) }
    }
  }).catch(error => { console.error(error); app.exit(1) })
  app.on('window-all-closed', () => app.quit())
}
