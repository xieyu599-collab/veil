// No Agent execution or network calls. Writes only into an isolated temporary
// directory; never benchmark persistence against the user's live workspace.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const sourceRoot = process.env.VEIL_BENCH_SOURCE || path.resolve(__dirname, '..')
const { chunksFor } = require(path.join(sourceRoot, 'src/workspace/personal-memory.cjs'))
const { saveWorkspaceState, workspaceSnapshot } = require(path.join(sourceRoot, 'src/workspace/local-workspace-state.cjs'))
const filename = process.argv[2]
if (!filename || !path.isAbsolute(filename)) throw Error('Pass an absolute workspace JSON path')
const state = JSON.parse(fs.readFileSync(filename, 'utf8'))
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-interaction-bench-'))
const workspace = { state, storagePath: path.join(directory, 'workspace.json') }
const result = { directory, bytes: fs.statSync(filename).size, messages: state.messages.length }
function measure(name, fn) {
  result[name] = Array.from({ length: 7 }, () => {
    const start = performance.now(); fn()
    return Math.round((performance.now() - start) * 100) / 100
  })
}
measure('summaryScanMs', () => chunksFor(workspace, { excludedGroupIds: [] }))
measure('snapshotMs', () => workspaceSnapshot({ state, detectedAgents: [], preparingRuns: new Map(), activeRuns: new Map() }))
measure('durableSaveMs', () => saveWorkspaceState(workspace.storagePath, state))
console.log(JSON.stringify(result))
