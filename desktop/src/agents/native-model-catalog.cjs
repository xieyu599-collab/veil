const { spawn } = require('node:child_process')
const { prepareCommand } = require('./cli/cli-discovery.cjs')
const { childEnvironment } = require('./cli/cli-process-support.cjs')
const { invocation } = require('./cli/cli-invocations.cjs')
const { configModelOption, configModelState } = require('./cli/acp-config-models.cjs')
const { workBuddySettings } = require('./cli/workbuddy-runtime.cjs')

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/
const ACP_KINDS = new Set(['hermes', 'kimi', 'mimo', 'opencode', 'deepseek-harness'])
const SUPPORTED_KINDS = new Set(['codex', 'claude', 'workbuddy', ...ACP_KINDS])
const safeName = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : ''

function normalizeModels(rows, format = 'codex', current = '') {
  const seen = new Set()
  return (Array.isArray(rows) ? rows : []).slice(0, 2000).flatMap(row => {
    const id = format === 'acp' ? row?.modelId : format === 'claude' ? row?.value : row?.model || row?.id
    if (!MODEL_ID.test(id || '') || seen.has(id) || row.hidden === true) return []
    seen.add(id)
    const efforts = format === 'codex' && Array.isArray(row.supportedReasoningEfforts)
      ? [...new Set(row.supportedReasoningEfforts.map(item => item.reasoningEffort).filter(item => /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(item)))] : []
    return [{ id, name: safeName(row.displayName || row.name) || id, efforts,
      defaultEffort: efforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : '',
      default: row.isDefault === true || id === current }]
  })
}

// An ACP Agent may publish the unstable `models` state or standard
// `configOptions`; both become the same switchable list for the settings UI.
function normalizeAcpModels(result) {
  const native = result?.models?.availableModels
  if (Array.isArray(native) && native.length) {
    return normalizeModels(native, 'acp', result?.models?.currentModelId)
  }
  const configured = configModelState(result)
  const providers = new Map()
  for (const group of configModelOption(result)?.options || []) {
    if (!Array.isArray(group?.options)) continue
    for (const row of group.options) if (typeof row?.value === 'string') providers.set(row.value, safeName(group.name || group.group))
  }
  return configured
    ? normalizeModels(configured.availableModels, 'acp', configured.currentModelId).map(model => {
        const provider = providers.get(configured.values.get(model.id))
        return provider ? { ...model, name: `${provider} · ${model.name}` } : model
      })
    : []
}

// Metadata requests only: no user prompt, model turn, shell command or tool call.
// Raw native replies (which can contain account information) stay in main.
function readNativeModels(agent, env, options = {}) {
  return new Promise((resolve, reject) => {
    let args
    const acp = ACP_KINDS.has(agent.kind)
    if (agent.kind === 'codex') {
      args = [...(options.sqliteHome ? ['-c', `sqlite_home=${JSON.stringify(options.sqliteHome.replaceAll('\\', '/'))}`] : []), 'app-server']
    } else if (agent.kind === 'workbuddy') {
      args = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-mode', 'plan']
    } else if (agent.kind === 'claude') {
      args = ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    } else if (acp) {
      args = invocation(agent.kind, agent.executable, options.cwd, '', { hermesAcpAvailable: true }).args
    } else return resolve({ models: [], supported: false })
    const prepared = prepareCommand(agent.executable, args)
    let child, buffer = '', bytes = 0, settled = false, nativeModel = '', nativeEffort = ''
    const rows = []
    const finish = (error, value) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      child?.stdin?.end(); child?.kill()
      if (error) reject(new Error('LOCAL_MODEL_CATALOG_UNAVAILABLE')); else resolve(value)
    }
    const timer = setTimeout(() => finish(true), options.timeoutMs || 25000)
    const send = message => child.stdin.write(JSON.stringify(message) + '\n')
    try {
      child = (options.spawnFn || spawn)(prepared.command, prepared.args, {
        cwd: options.cwd || env.CODEX_HOME,
        env: childEnvironment(agent, options.cwd || env.CODEX_HOME, { env, codexCredentialKey: options.credentialKey }, process.platform),
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
      })
      child.on('error', () => finish(true)); child.on('close', () => finish(true))
      child.stdin.on('error', () => finish(true)); child.stderr.on('data', () => {})
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 4 * 1024 * 1024) return finish(true)
        buffer += chunk
        let end
        while (!settled && (end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
          let msg
          try { msg = JSON.parse(line) } catch { continue }
          if (agent.kind === 'workbuddy' && msg.type === 'control_request') {
            send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Metadata only' } })
            continue
          }
          if (agent.kind === 'claude' || agent.kind === 'workbuddy') {
            if (msg.type !== 'control_response' || msg.response?.request_id !== 'models') continue
            if (msg.response.subtype === 'error') return finish(true)
            if (agent.kind === 'workbuddy') {
              const available = msg.response.response?.availableModels
              if (!Array.isArray(available)) return finish(true)
              return finish(false, { models: normalizeModels(available, 'acp').filter(model => !model.id.startsWith('custom-local:'))
                .map(model => ({ ...model, modelSource: 'native' })), supported: true })
            }
            return finish(false, { models: normalizeModels(msg.response.response?.models, 'claude'), supported: true })
          }
          // Discovery must never service file/terminal/permission requests.
          if (msg.method && Object.hasOwn(msg, 'id')) { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Metadata only' } }); continue }
          if (msg.error && [1, 2, 3].includes(msg.id)) return finish(true)
          if (msg.id === 1) {
            if (!acp) send({ method: 'initialized', params: {} })
            send({ ...(acp ? { jsonrpc: '2.0' } : {}), id: 2,
              method: acp ? 'session/new' : 'config/read',
              params: acp ? { cwd: options.cwd, mcpServers: [] } : { includeLayers: false } })
          } else if (msg.id === 2) {
            if (acp) return finish(false, { supported: true,
              models: normalizeAcpModels(msg.result) })
            nativeModel = MODEL_ID.test(msg.result?.config?.model || '') ? msg.result.config.model : ''
            nativeEffort = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(msg.result?.config?.model_reasoning_effort || '') ? msg.result.config.model_reasoning_effort : ''
            send({ id: 3, method: 'model/list', params: { limit: 100, includeHidden: false } })
          } else if (msg.id === 3 && !acp) {
            rows.push(...(Array.isArray(msg.result?.data) ? msg.result.data : []))
            if (msg.result?.nextCursor && rows.length < 2000) {
              send({ id: 3, method: 'model/list', params: { limit: 100, includeHidden: false, cursor: msg.result.nextCursor } })
            } else {
              const models = normalizeModels(rows)
              // A configured native model may be newer than the CLI's catalog.
              if (nativeModel && !models.some(model => model.id === nativeModel)) models.unshift({
                id: nativeModel, name: nativeModel, efforts: nativeEffort ? [nativeEffort] : [], defaultEffort: nativeEffort, default: true,
              })
              finish(false, { supported: true, models, nativeModel, nativeEffort })
            }
          }
        }
      })
      if (agent.kind === 'claude' || agent.kind === 'workbuddy') send({ type: 'control_request', request_id: 'models',
        request: { subtype: agent.kind === 'workbuddy' ? 'get_available_models' : 'initialize' } })
      else send({ ...(acp ? { jsonrpc: '2.0' } : {}), id: 1, method: 'initialize', params: acp
        ? { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'co-worker', version: '1.0.9' } }
        : { clientInfo: { name: 'co_worker_models', version: '1.0.9' }, capabilities: {} } })
    } catch { finish(true) }
  })
}

async function readWorkBuddyModels(agent, native, options = {}) {
  const custom = workBuddySettings(native).models.map(model => ({ ...model, efforts: [], default: false, modelSource: 'custom' }))
  try {
    const result = await readNativeModels(agent, native.env, options)
    const customIds = new Set(custom.map(model => model.id))
    return { supported: true, models: [...result.models.filter(model => !customIds.has(model.id)), ...custom] }
  } catch (error) {
    if (!custom.length) throw error
    return { supported: true, models: custom, warning: 'native-unavailable' }
  }
}

module.exports = { ACP_KINDS, MODEL_ID, SUPPORTED_KINDS, normalizeAcpModels, normalizeModels, readNativeModels, readWorkBuddyModels }
