const { SftpFiles, publicError } = require('../servers/sftp-files.cjs')
const METHODS = Object.freeze({ open: 1, list: 3, preview: 2, upload: 2, drop: 3, download: 2, transfers: 1, cancel: 2, retry: 2, mkdir: 3, rename: 3, remove: 2, close: 1 })

class SftpService {
  constructor(options) {
    this.options = options
    this.files = new SftpFiles(options)
  }
  register() {
    for (const [method, count] of Object.entries(METHODS)) {
      this.options.registerTrustedHandle(`sftp:${method}`, async (...args) => {
        if (this.options.isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
        if (args.length !== count) throw new Error('SFTP_INVALID')
        try { return await this.files[method](...args) }
        catch (error) { throw new Error(publicError(error)) }
      })
    }
  }
  close() { return this.files.closeAll() }
}
module.exports = { SftpService, METHODS }
