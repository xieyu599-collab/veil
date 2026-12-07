const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const path = require('node:path')
const { SshTerminalSessions, classifySshFailure } = require('../../src/servers/ssh-terminal-sessions.cjs')

function fixture() {
  const server = { id: '35b67c15-a5fd-45e2-aa79-ad6f471673bc', label: 'Build host', host: '192.0.2.20',
    username: 'ubuntu', port: 2222, keyName: 'id_ed25519', enabled: true }
  const events = [], calls = []
  const pty = { write: value => calls.push(['write', value]), resize: (...value) => calls.push(['resize', ...value]),
    kill: () => calls.push(['kill']), pause: () => calls.push(['pause']), resume: () => calls.push(['resume']),
    onData: fn => { pty.data = fn; return { dispose() {} } },
    onExit: fn => { pty.exit = fn; return { dispose() {} } } }
  const sessions = new SshTerminalSessions({ getServers: () => ({ list: () => [server] }),
    send: event => events.push(event), home: 'C:/Users/rain', sshExists: () => true,
    spawnPty: (...args) => { calls.push(['spawn', ...args]); return pty } })
  return { sessions, events, calls, pty, server }
}

test('terminal runs only fixed local OpenSSH against a saved host and keeps live input inside its registered session', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  assert.throws(() => f.sessions.create('missing'), /SSH_TERMINAL_NOT_FOUND/)
  assert.throws(() => f.sessions.start(tab.id, 1, 24), /SSH_TERMINAL_INVALID/)
  f.sessions.start(tab.id, 100, 32)
  assert.equal(f.calls[0][0], 'spawn')
  if (process.platform === 'win32') assert.match(f.calls[0][1], /OpenSSH[\\/]ssh\.exe$/)
  else assert.equal(f.calls[0][1], '/usr/bin/ssh')
  const [, , args, options] = f.calls[0]
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('ForwardAgent=no'))
  assert.ok(args.includes(path.join('C:/Users/rain', '.ssh', 'id_ed25519')))
  assert.equal(args.at(-1), 'ubuntu@192.0.2.20')
  assert.ok(args.includes('none'))
  assert.ok(args.includes('PermitLocalCommand=no'))
  assert.equal(options.name, 'xterm-256color')
  assert.deepEqual([options.cols, options.rows, options.cwd], [100, 32, 'C:/Users/rain'])
  assert.equal(options.env.TERM, 'xterm-256color')
  assert.equal(options.env.ProgramData, process.env.ProgramData)
  assert.equal(Object.keys(options.env).some(key => /TOKEN|SECRET|API_KEY|PASSWORD/i.test(key)), false)
  assert.throws(() => f.sessions.input('invalid', 'whoami\r'), /SSH_TERMINAL_NOT_FOUND/)
  assert.throws(() => f.sessions.input(tab.id, 'whoami\r'), /SSH_TERMINAL_INVALID/)
  f.pty.data('$ ')
  f.sessions.input(tab.id, 'whoami\r')
  f.sessions.resize(tab.id, 120, 40)
  assert.deepEqual(f.calls.slice(1), [['write', 'whoami\r'], ['resize', 120, 40]])
  f.pty.data('remote output')
  assert.deepEqual(f.events, [
    { type: 'state', id: tab.id, state: 'active' },
    { type: 'data', id: tab.id, seq: 1, data: '$ ' },
    { type: 'data', id: tab.id, seq: 2, data: 'remote output' },
  ])
  assert.throws(() => f.sessions.acknowledge(tab.id, 4), /SSH_TERMINAL_INVALID/)
  f.sessions.acknowledge(tab.id, 1)
  f.sessions.acknowledge(tab.id, 2)
  f.sessions.close(tab.id)
  assert.deepEqual(f.calls.at(-1), ['kill'])
  assert.throws(() => f.sessions.close(tab.id), /SSH_TERMINAL_NOT_FOUND/)
})

test('terminal chunks preserve Unicode code points and bounds output buffering', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  f.pty.data(`${'a'.repeat(16383)}😀${'b'.repeat(4)}`)
  const chunks = f.events.filter(event => event.type === 'data')
  assert.equal(chunks[0].data.length, 16383)
  assert.equal(chunks[1].data.endsWith('bbbb'), true)
  assert.equal(chunks[0].data.endsWith('\ud83d'), false)
  assert.throws(() => f.sessions.input(tab.id, 'x'.repeat(65537)), /SSH_TERMINAL_INVALID/)
  f.sessions.close(tab.id)
})

test('terminal pauses noisy PTY output until the renderer acknowledges buffered data', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  f.pty.data('x'.repeat(280 * 1024))
  assert.ok(f.calls.some(([kind]) => kind === 'pause'))
  for (const event of f.events.filter(value => value.type === 'data')) f.sessions.acknowledge(tab.id, event.seq)
  assert.ok(f.calls.some(([kind]) => kind === 'resume'))
  f.sessions.close(tab.id)
})

test('terminal closes an output stream that exceeds its bounded buffer', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  f.pty.data('x'.repeat(2 * 1024 * 1024))
  assert.equal(f.events.at(-1).type, 'overflow')
  assert.ok(f.calls.some(([kind]) => kind === 'kill'))
  assert.throws(() => f.sessions.input(tab.id, 'pwd\r'), /SSH_TERMINAL_INVALID/)
  f.sessions.close(tab.id)
})

test('terminal leaves OpenSSH connection failures in the session without marking it connected', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  f.pty.data('ssh: connect to host 192.0.2.20 port 2222: Connection refused\r\n')
  f.pty.exit({ exitCode: 255 })
  assert.equal(f.events.some(event => event.type === 'state' && event.state === 'active'), false)
  assert.match(f.events.find(event => event.type === 'data').data, /Connection refused/)
  assert.deepEqual(f.events.at(-1), { type: 'exit', id: tab.id, exitCode: 255, reason: 'NETWORK' })
  f.sessions.close(tab.id)
  assert.equal(f.calls.some(([kind]) => kind === 'kill'), false)
})

test('Windows OpenSSH can read configuration with the restricted terminal environment', {
  skip: process.platform !== 'win32',
}, () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  const [, executable, args, options] = f.calls[0]
  const result = require('node:child_process').spawnSync(executable, ['-G', ...args], {
    env: options.env, encoding: 'utf8', timeout: 10000, windowsHide: true,
  })
  assert.equal(result.status, 0, 'OpenSSH must resolve configuration without connecting to a server')
  assert.match(result.stdout, /hostname 192\.0\.2\.20/)
  f.sessions.close(tab.id)
})

test('terminal reports local PTY launch failures without exposing raw process errors', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.spawnPty = () => { const error = new Error('private executable path'); error.code = 'EACCES'; throw error }
  assert.throws(() => f.sessions.start(tab.id, 80, 24), error => error.message === 'SSH_TERMINAL_LAUNCH_DENIED')
  assert.equal(f.sessions.get(tab.id).status, 'closed')

  const retry = f.sessions.create(f.server.id)
  f.sessions.spawnPty = () => { throw new Error('private executable path') }
  assert.throws(() => f.sessions.start(retry.id, 80, 24), error => error.message === 'SSH_TERMINAL_PTY_UNAVAILABLE')
  assert.equal(f.sessions.get(retry.id).status, 'closed')
})

test('SSH failures have stable categories without copying diagnostics into status events', () => {
  for (const [output, reason] of [
    ['Host key verification failed.\r\n', 'HOST_KEY'],
    ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\r\n', 'HOST_KEY'],
    ['ubuntu@host: Permission denied (publickey).\r\n', 'AUTH'],
    ['Connection timed out\r\n', 'NETWORK'],
    ['Load key "private-path": invalid format\r\nPermission denied (publickey).', 'IDENTITY'],
    ['Warning: Identity file private-path not accessible: No such file or directory.', 'IDENTITY'],
    ['private-path: line 4: Bad configuration option: invalid', 'CONFIG'],
    ['Unexpected SSH failure', 'UNKNOWN'],
  ]) {
    const f = fixture(), tab = f.sessions.create(f.server.id)
    f.sessions.start(tab.id, 80, 24)
    f.pty.data(output)
    f.pty.exit({ exitCode: 255 })
    assert.deepEqual(f.events.at(-1), { type: 'exit', id: tab.id, exitCode: 255, reason })
    if (reason !== 'UNKNOWN') assert.equal(f.events.some(event => event.type === 'state'), false)
    assert.equal(f.sessions.get(tab.id).diagnostic, '')
    f.sessions.close(tab.id)
  }
})

test('SSH diagnostics survive split output and remain bounded during long sessions', () => {
  const f = fixture(), tab = f.sessions.create(f.server.id)
  f.sessions.start(tab.id, 80, 24)
  f.pty.data('ssh: connect to host example: Connection ref')
  f.pty.data('used\r\n')
  f.pty.exit({ exitCode: 255 })
  assert.equal(f.events.at(-1).reason, 'NETWORK')
  assert.equal(f.events.some(event => event.type === 'state'), false)
  f.sessions.close(tab.id)

  const active = f.sessions.create(f.server.id)
  f.sessions.start(active.id, 80, 24)
  f.pty.data('x'.repeat(20000))
  assert.ok(f.sessions.get(active.id).diagnostic.length <= 8192)
  f.pty.data('client_loop: send disconnect: Connection reset by peer\r\n')
  f.pty.exit({ exitCode: 255 })
  assert.equal(f.events.at(-1).reason, 'NETWORK')
  f.sessions.close(active.id)
})

test('successful logout and remote shell exit codes are not reported as SSH failures', () => {
  assert.equal(classifySshFailure('Connection closed', 0), null)
  for (const exitCode of [0, 1]) {
    const f = fixture(), tab = f.sessions.create(f.server.id)
    f.sessions.start(tab.id, 80, 24)
    f.pty.data('$ ')
    f.pty.data('Permission denied: remote command output\r\n')
    f.pty.exit({ exitCode })
    assert.deepEqual(f.events.at(-1), { type: 'exit', id: tab.id, exitCode })
    f.sessions.close(tab.id)
  }
})
