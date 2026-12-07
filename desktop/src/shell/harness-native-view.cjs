const ORIGIN = 'http://127.0.0.1:18123'
const { HarnessNativeLauncher } = require('./harness-native-launch.cjs')
const { HarnessNativeCopy } = require('./harness-native-copy.cjs')
const EMBEDDED_THEME = require('node:fs').readFileSync(require('node:path').join(__dirname, 'harness-native-theme.css'), 'utf8')
function localUrl(value) {
  try { const url = new URL(value); return url.origin === ORIGIN && !url.username && !url.password } catch { return false }
}
function bounds(value, size) {
  if (!value || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]))) throw new Error('HARNESS_VIEW_BOUNDS_INVALID')
  const x = Math.max(0, Math.min(size[0], Math.round(value.x)))
  const y = Math.max(0, Math.min(size[1], Math.round(value.y)))
  return { x, y, width: Math.max(0, Math.min(size[0] - x, Math.round(value.width))), height: Math.max(0, Math.min(size[1] - y, Math.round(value.height))) }
}
class HarnessNativeView {
  constructor({ WebContentsView, getWindow, getHarness, launcher = new HarnessNativeLauncher(), copyUi }) {
    Object.assign(this, { WebContentsView, getWindow, getHarness, launcher }); this.generation = 0
    if (copyUi) this.copyMenu = new HarnessNativeCopy({ ...copyUi, getWindow, getHarness, getContents: () => this.localContents() })
  }
  async show(rect) {
    const generation = ++this.generation
    const win = this.getWindow()
    if (!win || win.isDestroyed()) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    const area = bounds(rect, win.getContentSize())
    // A retained, healthy document already owns its authenticated browser session.
    // Returning to it must not depend on log reads, HTTP probes or new cookies.
    if (!this.isReady()) {
      if (!this.preparing) {
        this.preparing = this.prepare(win, area).finally(() => { this.preparing = null })
      }
      await this.preparing
    }
    if (generation !== this.generation || win.isDestroyed() || this.getWindow() !== win) return
    if (!this.isReady()) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    this.setBounds(area)
    if (!this.attached) { win.contentView.addChildView(this.view); this.attached = true }
    this.view.setVisible(true)
    this.startHistorySync()
    return { ready: true }
  }
  syncHistory() {
    return Promise.resolve().then(() => this.getHarness()?.syncNativeHistory?.()).catch(() => {})
  }
  startHistorySync() {
    if (this.historyTimer) return
    void this.syncHistory()
    this.historyTimer = setInterval(() => {
      if (!this.attached || !this.isReady()) return
      void this.syncHistory()
    }, 5000)
    this.historyTimer.unref?.()
  }
  stopHistorySync() {
    clearInterval(this.historyTimer)
    this.historyTimer = null
  }
  isReady() {
    return Boolean(this.readyView && this.readyView === this.view
      && !this.view.webContents.isDestroyed() && localUrl(this.view.webContents.getURL()))
  }
  async prepare(win, area) {
    this.stage = 'starting'
    await this.launcher.ensure()
    if (win.isDestroyed() || this.getWindow() !== win) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    if (!this.view || this.view.webContents.isDestroyed()) {
      const view = new this.WebContentsView({ webPreferences: { partition: 'persist:harness-native-workspace', preload: require('node:path').join(__dirname, 'harness-workspace-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false } })
      this.view = view
      this.lastBounds = null
      this.readyView = null
      this.documentVersion = 0
      view.setBackgroundColor('#00000000')
      view.setVisible(false)
      const invalidate = () => { if (this.view === view) { this.readyView = null; this.documentVersion++ } }
      view.webContents.on('did-start-loading', () => { invalidate(); this.themeReady = null })
      view.webContents.on('did-navigate', (_event, _url, status) => { this.responseStatus = status })
      view.webContents.on('did-finish-load', () => {
        if (this.view !== view) return
        this.themeReady = this.prepareDocument(view)
        this.themeReady.catch(() => {})
      })
      view.webContents.on('render-process-gone', invalidate)
      view.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) invalidate() })
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      for (const name of ['will-navigate', 'will-redirect']) view.webContents.on(name, (event, url) => { if (!localUrl(url)) event.preventDefault() })
      // Native Copy buttons use the browser's plain-text clipboard writer.
      // Grant writes only to this attached local top-level document; never
      // grant clipboard reads, frames, other contents or arbitrary permissions.
      const canWriteClipboard = (contents, permission, details) => permission === 'clipboard-sanitized-write'
        && contents === view.webContents && this.view === view && this.attached
        && !contents.isDestroyed() && localUrl(contents.getURL())
        && details?.isMainFrame === true && localUrl(details.requestingUrl)
      view.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(canWriteClipboard(contents, permission, details)))
      view.webContents.session.setPermissionCheckHandler((contents, permission, origin, details) => localUrl(origin) && canWriteClipboard(contents, permission, details))
      view.webContents.on('context-menu', (_event, params) => { void this.copyMenu?.show(view.webContents, params) })
      view.webContents.session.webRequest.onCompleted({ urls: [`${ORIGIN}/*`] }, details => {
        if (details.webContentsId === view.webContents.id && details.statusCode === 401) { this.authRejected = true; invalidate() }
      })
      win.once('closed', () => {
        this.generation++
        this.stopHistorySync()
        if (!view.webContents.isDestroyed()) view.webContents.close()
        if (this.view === view) { this.view = null; this.readyView = null; this.attached = false }
      })
    }
    const view = this.view
    if (this.attached) { win.contentView.removeChildView(view); this.attached = false }
    view.setVisible(false)
    this.setBounds(area)
    view.webContents.setBackgroundThrottling(false)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        this.stage = 'authenticating'
        const cookie = await this.getHarness().browserCookie()
        if (win.isDestroyed() || view.webContents.isDestroyed()) throw new Error('HARNESS_VIEW_UNAVAILABLE')
        for (const pair of cookie.split(';')) {
          const separator = pair.indexOf('=')
          if (separator < 1) continue
          await view.webContents.session.cookies.set({ url: ORIGIN, name: pair.slice(0, separator).trim(), value: pair.slice(separator + 1).trim(), httpOnly: true, sameSite: 'lax' })
        }
        this.themeReady = null
        this.responseStatus = 0
        this.authRejected = false
        try {
          this.stage = 'loading'
          await view.webContents.loadURL(ORIGIN)
          await (this.themeReady || this.prepareDocument(view))
          return
        } catch (error) {
          // Refresh a rejected login once; never loop or open an external browser.
          if (attempt || (!this.authRejected && ![401, 403].includes(this.responseStatus))) throw error
        }
      }
    } catch {
      this.readyView = null
      throw new Error(this.stage === 'authenticating' ? 'HARNESS_AUTH_FAILED' : 'HARNESS_LOAD_FAILED')
    } finally {
      if (!view.webContents.isDestroyed()) view.webContents.setBackgroundThrottling(true)
    }
  }
  async prepareDocument(view) {
    const version = this.documentVersion
    if (!localUrl(view.webContents.getURL()) || this.responseStatus >= 400 || this.authRejected) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    await view.webContents.insertCSS(EMBEDDED_THEME)
    // Give the themed document a layout/paint turn while it is still hidden.
    // The deadline also covers minimized windows whose frame callbacks pause.
    await view.webContents.executeJavaScript(`new Promise(resolve => {
      const timer = setTimeout(resolve, 250)
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
    })`)
    if (this.view !== view || view.webContents.isDestroyed() || version !== this.documentVersion
        || !localUrl(view.webContents.getURL())) throw new Error('HARNESS_VIEW_UNAVAILABLE')
    this.readyView = view
    this.stage = 'ready'
  }
  setBounds(area) {
    if (this.lastBounds && ['x', 'y', 'width', 'height'].every(key => area[key] === this.lastBounds[key])) return
    this.view.setBounds(area)
    this.lastBounds = area
  }
  resize(rect) { if (this.attached) this.setBounds(bounds(rect, this.getWindow().getContentSize())) }
  localContents() {
    const contents = this.view?.webContents
    if (!this.attached || !contents || contents.isDestroyed() || !localUrl(contents.getURL())) throw new Error('HARNESS_QUOTE_UNAVAILABLE')
    return contents
  }
  async selectedText() {
    try { return String(await this.localContents().executeJavaScript("String(window.getSelection?.() || '').slice(0, 16000)")).slice(0, 16000) }
    catch { return '' }
  }
  async suspend() {
    const generation = ++this.generation
    let previewDataUrl = ''
    try {
      // Only capture the attached local Harness page, never the desktop or a caller-supplied target.
      const contents = this.localContents()
      const image = await contents.capturePage()
      if (generation !== this.generation) return { previewDataUrl: '' }
      if (!image.isEmpty() && contents === this.localContents()) {
        const { width, height } = image.getSize()
        const scale = Math.min(1, 1600 / Math.max(width, height))
        const thumbnail = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }) : image
        const value = thumbnail.toDataURL()
        if (value.startsWith('data:image/png;base64,') && value.length <= 8 * 1024 * 1024) previewDataUrl = value
      }
    } catch { /* Capture failure must still let the confirmation cover the native page. */ }
    if (generation === this.generation) this.hide()
    return { previewDataUrl }
  }
  async appendQuote(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 140000) throw new Error('CONSULTATION_INPUT_INVALID')
    const contents = this.localContents()
    // Only focus the known native composer. Text travels through insertText,
    // never script interpolation, DOM HTML, key presses or a submit action.
    const result = await contents.executeJavaScript(`(() => {
      const seat = document.querySelector('[data-composer-seat]')
      const editor = seat?.querySelector('textarea:not(:disabled):not([readonly]), [data-composer-input][contenteditable="true"]')
      if (!editor || !editor.getClientRects().length || editor.getAttribute('aria-disabled') === 'true') return null
      editor.focus()
      if (document.activeElement !== editor) return null
      const hasText = Boolean(editor.value ?? editor.textContent)
      if (editor instanceof HTMLTextAreaElement) editor.setSelectionRange(editor.value.length, editor.value.length)
      else { const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range) }
      return { hasText }
    })()`)
    if (!result || contents !== this.localContents()) throw new Error('HARNESS_QUOTE_UNAVAILABLE')
    await contents.insertText(`${result.hasText ? '\n\n' : ''}${text}`)
    return true
  }
  hide() {
    this.generation++
    this.stopHistorySync()
    if (this.view && this.attached) {
      this.getWindow()?.contentView.removeChildView(this.view)
      this.attached = false
      void this.syncHistory()
    }
  }
}
module.exports = { HarnessNativeView, bounds, localUrl }
