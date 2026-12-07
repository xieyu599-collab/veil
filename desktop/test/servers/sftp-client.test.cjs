const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough, Writable } = require('node:stream')
const { SftpClient, Reader, packet, str, u32 } = require('../../src/servers/sftp-client.cjs')

function harness() {
  const child = new EventEmitter(), calls = [], requests = []
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { child.killed = true }
  child.stdin = new Writable({ write(data, _encoding, done) { requests.push(Buffer.from(data)); done() } })
  const client = new SftpClient({ server: { keyName: 'id_ed25519', host: '192.0.2.20', port: 22, username: 'ubuntu' },
    spawnFn: (...args) => { calls.push(args); return child }, timeout: 500 })
  return { client, child, calls, requests }
}
async function ready(h) {
  const pending = h.client.connect(); h.child.stdout.write(packet(2, u32(3), str('posix-rename@openssh.com'), str('1'))); await pending
}

test('native SSH SFTP uses strict host verification and no shell with fragmented binary frames', async () => {
  const h = harness(); await ready(h)
  const [, args, options] = h.calls[0]
  assert.ok(args.includes('StrictHostKeyChecking=yes')); assert.ok(args.includes('BatchMode=yes'))
  assert.ok(args.includes('ForwardAgent=no')); assert.ok(args.includes('ClearAllForwardings=yes'))
  assert.deepEqual(args.slice(-3), ['-s', 'ubuntu@192.0.2.20', 'sftp']); assert.equal(options.shell, undefined)
  const pending = h.client.realpath('.')
  await new Promise(resolve => setImmediate(resolve))
  const request = new Reader(h.requests[1].subarray(5)), id = request.int()
  assert.equal(request.text(), '.')
  const reply = packet(104, u32(id), u32(1), str('/home/ubuntu'), str(''), u32(0))
  h.child.stdout.write(reply.subarray(0, 3)); h.child.stdout.write(reply.subarray(3, 12)); h.child.stdout.write(reply.subarray(12))
  assert.equal(await pending, '/home/ubuntu'); h.client.stop()
})

test('remote paths stay binary data, not commands; status errors omit server-supplied secrets', async () => {
  const h = harness(); await ready(h)
  const pending = h.client.stat('/tmp/a;$(secret) "file"')
  await new Promise(resolve => setImmediate(resolve))
  const request = new Reader(h.requests[1].subarray(5)), id = request.int()
  assert.equal(request.text(), '/tmp/a;$(secret) "file"')
  h.child.stdout.write(packet(101, u32(id), u32(3), str('private-secret-server-message'), str('')))
  await assert.rejects(pending, error => error.code === 'SFTP_PERMISSION' && !error.message.includes('secret'))
  h.client.stop()
})

test('malformed packet stops transport and rejects every pending request', async () => {
  const h = harness(); await ready(h)
  const pending = h.client.stat('/tmp/test')
  await new Promise(resolve => setImmediate(resolve))
  h.child.stdout.write(u32(4 * 1024 * 1024))
  await assert.rejects(pending, /SFTP_PROTOCOL/); assert.equal(h.child.killed, true)
  await assert.rejects(h.client.connect(), /SFTP_DISCONNECTED/)
})

test('host-key failures and timeouts terminate without leaking local key paths', async () => {
  const h = harness(), pending = h.client.connect()
  h.child.stderr.write('Host key verification failed. private-local-key-path')
  h.child.emit('close', 255)
  await assert.rejects(pending, error => error.code === 'SFTP_HOST_KEY' && !error.message.includes('private'))
  const timed = harness(); timed.client.timeout = 5
  await assert.rejects(timed.client.connect(), /SFTP_TIMEOUT/); assert.equal(timed.child.killed, true)
})

test('truncated status payload rejects its own waiter instead of hanging after timeout removal', async () => {
  const h = harness(); await ready(h)
  const pending = h.client.stat('/tmp/test')
  await new Promise(resolve => setImmediate(resolve))
  const request = new Reader(h.requests[1].subarray(5)), id = request.int()
  h.child.stdout.write(packet(101, u32(id), u32(3)))
  await assert.rejects(pending, /SFTP_PROTOCOL/); assert.equal(h.client.pending.size, 0)
})

test('binary parsing rejects out-of-bounds fields and unsafe 64-bit sizes', () => {
  assert.throws(() => new Reader(u32(9000)).bytes(), /SFTP_PROTOCOL/)
  assert.throws(() => new Reader(Buffer.alloc(8, 255)).long(), /SFTP_LIMIT/)
})
