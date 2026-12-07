const { randomUUID } = require('node:crypto')

// WebP/GIF decoding uses Chromium in an unattached sandboxed view. No Node,
// preload, navigation, files or network; it never becomes a visible window.
function createMobileImageDecoder(WebContentsView) {
  let view, ready, tail = Promise.resolve(), pending = 0, epoch = 0
  const close = () => { epoch++; if (view && !view.webContents.isDestroyed()) view.webContents.close(); view = null; ready = null }
  const decode = async (bytes, mimeType, dimensions) => {
    if (pending >= 4) throw new Error('image-decoder-busy')
    pending++
    const generation = epoch
    const job = tail.then(async () => {
      if (generation !== epoch) throw new Error('image-decoder-closed')
      let timer
      try {
        if (!view || view.webContents.isDestroyed()) {
          view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
            backgroundThrottling: false, webSecurity: true, partition: 'mobile-image-' + randomUUID() } })
          const contents = view.webContents
          contents.setWindowOpenHandler(() => ({ action: 'deny' }))
          contents.on('will-navigate', event => event.preventDefault())
          contents.session.on('will-download', event => event.preventDefault())
          const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; connect-src 'none'; script-src 'none'">`
          ready = contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        }
        const contents = view.webContents
        const task = async () => {
          await ready
          const source = 'data:' + mimeType + ';base64,' + bytes.toString('base64')
          const script = `(async () => {
            const image = new Image(); image.src = ${JSON.stringify(source)}; await image.decode();
            const scale = Math.min(1, 960 / Math.max(image.naturalWidth, image.naturalHeight));
            if (image.naturalWidth !== ${dimensions.width} || image.naturalHeight !== ${dimensions.height}) throw new Error('image-size-mismatch');
            const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(image.naturalWidth * scale)); c.height = Math.max(1, Math.round(image.naturalHeight * scale));
            const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0, c.width, c.height);
            const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
            let opaque = true; for (let i = 3; opaque && i < pixels.length; i += 4) if (pixels[i] !== 255) opaque = false;
            const png = c.toDataURL('image/png');
            const jpeg = opaque ? c.toDataURL('image/jpeg', .82) : png;
            image.src = ''; return jpeg.length < png.length ? jpeg : png;
          })()`
          const result = await contents.executeJavaScript(script)
          if (typeof result !== 'string' || result.length > 700000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(result)) throw new Error('image-preview-invalid')
          const [header, data] = result.split(',')
          return { bytes: Buffer.from(data, 'base64'), mimeType: header.slice(5, header.indexOf(';')) }
        }
        return await Promise.race([task(), new Promise((_, reject) => { timer = setTimeout(() => { close(); reject(new Error('image-decoder-timeout')) }, 10000); timer.unref?.() })])
      } finally { clearTimeout(timer) }
    })
    tail = job.catch(() => {})
    try { return await job } finally { pending-- }
  }
  decode.close = close
  return decode
}
module.exports = { createMobileImageDecoder }
