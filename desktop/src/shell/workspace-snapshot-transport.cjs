const { Worker } = require('node:worker_threads')
const path = require('node:path')
function createSnapshotTransport(send) {
  let worker, busy=false, latest=null, active=null, stopped=false
  function flush() {
    if (busy || !latest || stopped) return
    if (!worker) {
      worker = new Worker(path.join(__dirname,'workspace-snapshot-worker.cjs'))
      worker.on('message', value=>{busy=false;active=null;worker.unref();send(value);flush()})
      const fail=()=>{const failed=worker;worker=null;busy=false;const full=latest||active;latest=null;active=null;failed?.terminate();if(full&&!stopped)send(full)}
      worker.on('error',fail)
      worker.unref()
    }
    const value=latest;latest=null;busy=true;active=value
    try { worker.ref();worker.postMessage(value) } catch { busy=false;active=null;worker.unref();send(value) }
  }
  return {push(value){latest=value;flush()},async close(){stopped=true;latest=null;if(worker)await worker.terminate()}}
}
module.exports={createSnapshotTransport}
