const { isTrustedLocalRenderer } = require('./main-renderer-security.cjs')

const MAX_CLIPBOARD_TEXT_LENGTH = 2 * 1024 * 1024

// Only the registered local app windows may write plain text. Do not expose
// clipboard reads, arbitrary formats, or a generic Electron/IPC bridge.
function registerClipboardIpc({ ipcMain, clipboard, getWindows, frontendPath, isShuttingDown }) {
  ipcMain.handle('local-clipboard:write-text', async (event, ...args) => {
    if (isShuttingDown()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
    const trusted = getWindows().some(win => win && !win.isDestroyed()
      && isTrustedLocalRenderer(event, win.webContents, frontendPath))
    if (!trusted) throw new Error('DESKTOP_CLIENT_ACCESS_DENIED')
    if (args.length !== 1 || typeof args[0] !== 'string' || args[0].length > MAX_CLIPBOARD_TEXT_LENGTH) {
      throw new Error('LOCAL_CLIPBOARD_TEXT_INVALID')
    }
    try {
      // Electron 45 returns a Promise; await also supports older synchronous APIs.
      await clipboard.writeText(args[0])
      return true
    } catch {
      throw new Error('LOCAL_CLIPBOARD_WRITE_FAILED')
    }
  })
}

module.exports = { MAX_CLIPBOARD_TEXT_LENGTH, registerClipboardIpc }
