const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { HarnessNativeLauncher } = require('../../src/shell/harness-native-launch.cjs')
const offline = () => Object.assign(new Error('offline'), { cause: { code: 'ECONNREFUSED' } })

test('reuses an available native server without launching anything', async () => {
  const launcher = new HarnessNativeLauncher({ fetch: async () => ({ status: 200 }), spawnProcess() { assert.fail('must reuse server') } })
  await launcher.ensure()
})

test('waits beyond the old 35-second limit and never spawns again while a timed-out child lives', async t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'harness-slow-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const entry=path.join(home,'node_modules/@deepseek-ai/dsh/lib/bin.js'),node=path.join(home,'node.exe')
  fs.mkdirSync(path.dirname(entry),{recursive:true});fs.writeFileSync(entry,'');fs.writeFileSync(node,'')
  let clock=0,calls=0,readyAt=100000
  const launcher=new HarnessNativeLauncher({home,node,now:()=>clock,sleep:async ms=>{clock+=ms},fetch:async()=>{if(clock<readyAt)throw offline();return {status:200}},spawnProcess:()=>{calls++;const child=new EventEmitter();child.unref=()=>{};return child}})
  await assert.rejects(launcher.ensure(),/HARNESS_START_TIMEOUT/)
  assert.equal(clock,90000)
  await launcher.ensure()
  assert.equal(calls,1)
  assert.equal(clock,100000)
})

test('detects a failed child immediately while accepting a server started by a competing launcher',async()=>{
  const launcher=new HarnessNativeLauncher({fetch:async()=>{throw offline()}})
  launcher.childFailed=true
  await assert.rejects(launcher.waitForServer(),/HARNESS_START_EXITED/)
  launcher.fetch=async()=>({status:200})
  await launcher.waitForServer()
})

test('concurrent opens launch one hidden loopback server with the native data directory', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-launch-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const entry = path.join(home, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  fs.mkdirSync(path.dirname(entry), { recursive: true }); fs.writeFileSync(entry, '')
  const node = path.join(home, 'node.exe'); fs.writeFileSync(node, '')
  let started = false, calls = 0
  const launcher = new HarnessNativeLauncher({ home, node,
    fetch: async () => { if (!started) throw offline(); return {status:200} },
    now: (() => { let clock = 0; return () => clock++ })(), sleep: async () => {},
    spawnProcess(executable, args, options) {
      calls++; started = true
      assert.equal(executable, node)
      assert.deepEqual(args, [entry, 'web', '--host', '127.0.0.1', '--port', '18123', '--no-open'])
      assert.equal(options.windowsHide, true)
      assert.equal(options.env.DSH_HOME, path.join(home, 'data'))
      const child = new EventEmitter(); child.unref = () => {}; return child
    },
  })
  await Promise.all([launcher.ensure(), launcher.ensure()])
  assert.equal(calls, 1)
})

test('a transient timeout or refusal reuses the recovered server without spawning', async () => {
  for (const error of [Object.assign(Error('slow'), { name: 'TimeoutError' }), offline()]) {
    let reads = 0, clock = 0
    const launcher = new HarnessNativeLauncher({ fetch: async () => { if (++reads === 1) throw error; return { status: 200 } },
      now: () => clock, sleep: async ms => { clock += ms }, spawnProcess: () => assert.fail('must not replace server') })
    await launcher.ensure()
    assert.equal(reads, 2)
  }
})

test('HTTP startup failures and persistent timeouts never report ready or spawn a competing server', async () => {
  for (const status of [500, 503, 404, 'timeout']) {
    let clock = 0, canceled = 0
    const launcher = new HarnessNativeLauncher({ fetch: async () => {
      if (status === 'timeout') throw Object.assign(Error('slow'), { name: 'TimeoutError' })
      return { status, body: { cancel: async () => { canceled++ } } }
    }, now: () => clock, sleep: async ms => { clock += ms }, spawnProcess: () => assert.fail('must not replace listener') })
    assert.equal(await launcher.available(), false)
    await assert.rejects(launcher.ensure(), /HARNESS_START_TIMEOUT/)
    assert.equal(clock, 90000)
    if (status !== 'timeout') assert.ok(canceled > 0)
  }
})

test('starting HTTP responses recover without launching, and refusals must be consecutive', async () => {
  for (const sequence of [[503, 503, 302], ['refused', 'refused', 503, 'refused', 'refused', 200]]) {
    let clock = 0, index = 0
    const launcher = new HarnessNativeLauncher({ fetch: async () => {
      const status = sequence[index++]; if (status === 'refused') throw offline(); return { status }
    }, now: () => clock, sleep: async ms => { clock += ms }, spawnProcess: () => assert.fail('must not spawn') })
    await launcher.ensure()
    assert.equal(index, sequence.length)
  }
})
