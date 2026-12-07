const { SshTerminalSessions } = require('../servers/ssh-terminal-sessions.cjs')

const METHODS = Object.freeze({ list: 0, create: 1, start: 3, input: 2, resize: 3, acknowledge: 2, close: 1 })

// SSH sessions are served to the main, trusted local renderer. The renderer
// receives only a saved server id and terminal input; process details remain
// in the main process.
class SshTerminalService {
  constructor({ getServers, registerTrustedHandle, send, isShutdownStarted, spawnPty }) {
    Object.assign(this, { getServers, registerTrustedHandle, send, isShutdownStarted, spawnPty })
    this.sessions = new SshTerminalSessions({ getServers, send, spawnPty })
  }
  register() {
    for (const [method, count] of Object.entries(METHODS)) {
      this.registerTrustedHandle(`ssh-terminal:${method}`, (...args) => {
        if (this.isShutdownStarted()) throw new Error('DESKTOP_CLIENT_SHUTTING_DOWN')
        if (args.length !== count) throw new Error('SSH_TERMINAL_INVALID')
        if (method === 'list') return this.sessions.servers()
        return this.sessions[method](...args)
      })
    }
  }
  close() { this.sessions.dispose() }
}

module.exports = { SshTerminalService }
