// Manual asset generation only. Run using desktop/node_modules/electron/dist/electron.exe.
// Delete ELECTRON_RUN_AS_NODE from the environment first. Requires Python/Pillow.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')

app.commandLine.appendSwitch('force-device-scale-factor', '1')
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'co-worker-startup-art-'))
app.setPath('userData', path.join(temporary, 'profile'))
app.whenReady().then(async () => {
  const publicDirectory = path.resolve(__dirname, '../public')
  const page = path.join(temporary, 'source.html')
  const css = pathToFileURL(path.join(publicDirectory, 'startup.css')).href
  const portrait = pathToFileURL(path.join(publicDirectory, 'startup/portrait-wallpaper-1080.png')).href
  fs.writeFileSync(page, `<!doctype html><link rel="stylesheet" href="${css}">
    <style>.startup-artwork{opacity:var(--artwork-opacity,0)!important;transform:scale(1.02)!important;animation:none!important;visibility:visible!important}</style>
    <main class="startup"><section class="startup-scene"><div class="startup-ambient"></div>
    <img class="startup-artwork" src="${portrait}"><div class="startup-shade"></div>
    <div class="startup-grain"></div><div class="startup-grid"></div></section></main>`)
  const window = new BrowserWindow({ show: false, width: 1280, height: 720, useContentSize: true, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false } })
  await window.loadFile(page)
  await window.webContents.executeJavaScript('Promise.all([...document.images].map(image=>image.decode()))')
  for (const [name, ambient, artwork] of [['neutral', 0, 0], ['ambient', 1, 0], ['scene', 1, 1]]) {
    await window.webContents.executeJavaScript(`(async()=>{const root=document.querySelector('.startup');root.style.setProperty('--ambient-reveal','${ambient}');root.style.setProperty('--ambient-scale','1');root.style.setProperty('--artwork-opacity','${artwork}');await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))})()`)
    // Allow the compositor to commit after style changes in this hidden window.
    await new Promise(resolve => setTimeout(resolve, 150))
    const image = await window.webContents.capturePage()
    fs.writeFileSync(path.join(temporary, `startup-${name}.png`), image.toPNG())
  }
  const result = spawnSync('python', [path.join(__dirname, 'prepare-startup-art.py'), temporary], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(result.stderr || 'Artwork conversion failed')
  console.log(result.stdout)
  window.destroy()
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
// Electron may still hold cache files at exit. Scratch data stays under os.tmpdir().
