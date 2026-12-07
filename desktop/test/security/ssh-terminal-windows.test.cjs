const test = require('node:test')
const assert = require('node:assert/strict')
const { SshTerminalService } = require('../../src/shell/ssh-terminal-service.cjs')

test('SSH terminal service exposes bounded methods to the trusted workbench renderer without opening a window', () => {
  const handlers = new Map(), events = []
  const server = { id: '11111111-2222-4333-8444-555555555555', label: 'Build host', host: '192.0.2.20',
    port: 22, username: 'ubuntu', keyName: 'id_ed25519', enabled: true }
  const service = new SshTerminalService({
    getServers: () => ({ list: () => [server] }),
    registerTrustedHandle: (name, handler) => handlers.set(name, handler),
    send: event => events.push(event),
    isShutdownStarted: () => false,
    spawnPty: () => ({
      write() {}, resize() {}, kill() {},
      onData(fn) { this.data = fn; return { dispose() {} } },
      onExit(fn) { this.exit = fn; return { dispose() {} } },
    }),
  })
  service.register()
  assert.deepEqual([...handlers.keys()], [
    'ssh-terminal:list', 'ssh-terminal:create', 'ssh-terminal:start', 'ssh-terminal:input',
    'ssh-terminal:resize', 'ssh-terminal:acknowledge', 'ssh-terminal:close',
  ])
  assert.deepEqual(handlers.get('ssh-terminal:list')(), [{ id: server.id, label: server.label, host: server.host, port: server.port, username: server.username }])
  assert.throws(() => handlers.get('ssh-terminal:create')(), /SSH_TERMINAL_INVALID/)
  const tab = handlers.get('ssh-terminal:create')(server.id)
  assert.equal(tab.serverId, server.id)
  assert.equal('open' in service, false)
  assert.deepEqual(events, [])
  service.close()
})

test('SSH terminal service rejects actions once shutdown begins', () => {
  const handlers = new Map()
  const service = new SshTerminalService({
    getServers: () => ({ list: () => [] }),
    registerTrustedHandle: (name, handler) => handlers.set(name, handler),
    send() {},
    isShutdownStarted: () => true,
  })
  service.register()
  assert.throws(() => handlers.get('ssh-terminal:list')(), /DESKTOP_CLIENT_SHUTTING_DOWN/)
})
