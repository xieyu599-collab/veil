const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { SftpFiles, remotePath, fileName } = require('../../src/servers/sftp-files.cjs')
const { fail } = require('../../src/servers/sftp-client.cjs')
const { SftpService } = require('../../src/shell/sftp-service.cjs')

const server = { id: '11111111-2222-4333-8444-555555555555', label: 'Test', host: '192.0.2.20', username: 'ubuntu', port: 22, keyName: 'id_ed25519', enabled: false }
function harness(t) {
  const files = new Map([['/home/user/hello.md', Buffer.from('# Hello\n\nText')]]), events = [], clients = [], prompts = []
  let response = 0, savePath, listing = [{ name: 'hello.md', type: 'file', size: 13 }], writeGate, failWrite = false
  const attrs = name => { if (!files.has(name)) throw fail('NOT_FOUND'); return { size: files.get(name).length, modified: 1000, mode: 0x81a4 } }
  const service = new SftpFiles({ getServers: () => ({ list: () => [server] }), send: event => events.push(event),
    getMainWindow: () => ({}), getLocale: () => 'zh',
    dialog: { showMessageBox: async (_window, input) => { prompts.push(input); return { response } }, showSaveDialog: async () => ({ filePath: savePath, canceled: !savePath }) },
    clientFactory: () => {
      const client = {
        closed: false, connect: async () => client, realpath: async () => '/home/user',
        list: async () => listing, stat: async name => attrs(name),
        open: async (name, flags) => { if (flags & 8) { if (files.has(name)) throw fail('EXISTS'); files.set(name, Buffer.alloc(0)) } else attrs(name); return name },
        closeHandle: async () => {},
        read: async (handle, offset, size) => files.get(handle).subarray(offset, offset + size),
        write: async (handle, offset, data) => {
          if (failWrite) throw fail('PERMISSION')
          if (writeGate) await writeGate
          if (client.closed) throw fail('CANCELLED')
          const next = Buffer.alloc(Math.max(files.get(handle).length, offset + data.length)); files.get(handle).copy(next); data.copy(next, offset); files.set(handle, next)
        },
        rename: async (from, to, replace) => { if (files.has(to) && !replace) throw fail('EXISTS'); files.set(to, files.get(from)); files.delete(from) },
        remove: async name => { files.delete(name) }, mkdir: async name => { files.set(name, Buffer.alloc(0)) },
        stop: () => { client.closed = true },
      }
      clients.push(client); return client
    },
  })
  t.after(() => service.closeAll())
  return { service, files, clients, events, prompts,
    setResponse: value => { response = value }, setSavePath: value => { savePath = value },
    setListing: value => { listing = value }, setGate: value => { writeGate = value }, setFailWrite: value => { failWrite = value } }
}
async function temp(t) { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'veil-sftp-')); t.after(() => fs.rm(directory, { recursive: true, force: true })); return directory }
async function settle(h) { for (;;) { const tasks = [...h.service.tasks.values()].filter(task => task.promise); await Promise.all(tasks.map(task => task.promise)); if (!h.service.running) return } }

test('manual SFTP works without granting Agent query access; directory IPC is paged and validated', async t => {
  const h = harness(t), session = await h.service.open(server.id)
  assert.equal(server.enabled, false); assert.equal(session.directory, '/home/user')
  h.setListing(Array.from({ length: 700 }, (_, i) => ({ name: `file-${i}`, type: 'file' })))
  const first = await h.service.list(session.id, '/home/user', 0), second = await h.service.list(session.id, '/home/user', 250)
  assert.equal(first.rows.length, 250); assert.equal(first.total, 700); assert.equal(second.rows[0].name, 'file-250')
  await assert.rejects(h.service.list(session.id, '/tmp', 250), /SFTP_STALE/)
  assert.throws(() => remotePath('relative'), /SFTP_INVALID/); assert.throws(() => fileName('../secret'), /SFTP_INVALID/)
  assert.throws(() => fileName('bad\0name'), /SFTP_INVALID/)
})

test('preview preserves Markdown as text and refuses binary or oversized content', async t => {
  const h = harness(t), session = await h.service.open(server.id)
  assert.equal((await h.service.preview(session.id, '/home/user/hello.md')).text, '# Hello\n\nText')
  h.files.set('/bin', Buffer.from([0, 1, 2])); h.files.set('/large', Buffer.alloc(129 * 1024))
  await assert.rejects(h.service.preview(session.id, '/bin'), /SFTP_PREVIEW_LIMIT/)
  await assert.rejects(h.service.preview(session.id, '/large'), /SFTP_PREVIEW_LIMIT/)
})

test('uploads stream to temporary targets, commit complete bytes, and never expose local paths', async t => {
  const h = harness(t), directory = await temp(t), local = path.join(directory, 'sample.md')
  const bytes = Buffer.alloc(420000, 65); await fs.writeFile(local, bytes)
  const session = await h.service.open(server.id), rows = await h.service.drop(session.id, '/home/user', [local])
  await settle(h)
  assert.deepEqual(h.files.get('/home/user/sample.md'), bytes)
  assert.equal(h.service.transfers(session.id)[0].status, 'completed')
  assert.ok(![...h.files.keys()].some(name => name.endsWith('.part')))
  assert.equal(JSON.stringify([...rows, ...h.events]).includes(directory), false)
})

test('overwrite requires a native confirmation and decline preserves original bytes', async t => {
  const h = harness(t), directory = await temp(t), local = path.join(directory, 'hello.md')
  await fs.writeFile(local, 'replacement'); h.setResponse(1)
  const session = await h.service.open(server.id)
  await h.service.drop(session.id, '/home/user', [local]); await settle(h)
  assert.equal(h.files.get('/home/user/hello.md').toString(), '# Hello\n\nText')
  assert.equal(h.service.transfers(session.id)[0].error, 'SFTP_DECLINED')
  assert.equal(h.prompts[0].defaultId, 1)
})

test('transfer errors clean temporary files; retry starts a fresh transfer', async t => {
  const h = harness(t), directory = await temp(t), local = path.join(directory, 'retry.txt')
  await fs.writeFile(local, 'retry contents'); h.setFailWrite(true)
  const session = await h.service.open(server.id), [row] = await h.service.drop(session.id, '/home/user', [local])
  await settle(h)
  assert.equal(h.files.has('/home/user/retry.txt'), false); assert.ok(![...h.files.keys()].some(name => name.endsWith('.part')))
  h.setFailWrite(false); const retry = h.service.retry(session.id, row.id); await settle(h)
  assert.equal(retry.id, row.id); assert.equal(h.files.get('/home/user/retry.txt').toString(), 'retry contents')
  assert.equal(h.service.transfers(session.id).length, 1)
})

test('two-worker queue supports cancellation without stopping the browsing connection', async t => {
  const h = harness(t), directory = await temp(t), paths = []
  for (let i = 0; i < 3; i++) { const name = path.join(directory, `cancel-${i}.txt`); await fs.writeFile(name, 'test'); paths.push(name) }
  let release; h.setGate(new Promise(resolve => { release = resolve }))
  const session = await h.service.open(server.id), rows = await h.service.drop(session.id, '/home/user', paths)
  assert.equal(h.service.running, 2); assert.equal(h.service.tasks.get(rows[2].id).status, 'queued')
  h.service.cancel(session.id, rows[0].id); h.service.cancel(session.id, rows[2].id); release(); await settle(h)
  assert.equal(h.clients[0].closed, false)
  assert.equal(h.service.tasks.get(rows[0].id).status, 'cancelled'); assert.equal(h.service.tasks.get(rows[2].id).status, 'cancelled')
  assert.equal(h.files.has('/home/user/cancel-0.txt'), false)
})

test('downloads write through a local temporary file and validate complete bytes', async t => {
  const h = harness(t), directory = await temp(t), destination = path.join(directory, 'download.md')
  h.setSavePath(destination)
  const session = await h.service.open(server.id)
  await h.service.download(session.id, '/home/user/hello.md'); await settle(h)
  assert.equal(await fs.readFile(destination, 'utf8'), '# Hello\n\nText')
  assert.deepEqual(await fs.readdir(directory), ['download.md'])
})

test('delete confirmation is required; rejected and root mutations are safe', async t => {
  const h = harness(t), session = await h.service.open(server.id)
  h.setResponse(1); assert.equal(await h.service.remove(session.id, '/home/user/hello.md'), false)
  assert.equal(h.files.has('/home/user/hello.md'), true)
  h.setResponse(0); assert.equal(await h.service.remove(session.id, '/home/user/hello.md'), true)
  await assert.rejects(h.service.remove(session.id, '/'), /SFTP_INVALID/)
  await assert.rejects(h.service.rename(session.id, '/', 'x'), /SFTP_INVALID/)
})

test('SFTP IPC checks argument counts and redacts arbitrary filesystem errors', async () => {
  const handlers = new Map()
  const service = new SftpService({ registerTrustedHandle: (name, fn) => handlers.set(name, fn), isShutdownStarted: () => false })
  service.register()
  await assert.rejects(handlers.get('sftp:open')(), /SFTP_INVALID/)
  service.files.open = async () => { throw new Error('EACCES C:\\secret\\id_ed25519') }
  await assert.rejects(handlers.get('sftp:open')('id'), error => error.message === 'SFTP_UNAVAILABLE')
  assert.equal(handlers.has('sftp:exec'), false)
})
