// Some ACP Agents publish their session choices through `configOptions`
// instead of the unstable `models` state. DeepSeek Harness models a provider
// and a model as one select option whose value is a JSON string such as
// `["deepseek-official","deepseek-v4-flash"]`, so Veil needs a stable id
// per choice plus the exact value to echo back through
// `session/set_config_option`.
//
// Nothing here trusts the payload: ids must survive the model-id shape other
// modules already validate, and a response that offers no usable choice
// returns null so the caller keeps its previous behaviour.

const MODEL_OPTION_ID = 'model'
const MAX_MODEL_CHOICES = 200
const UNSAFE_ID_CHARACTERS = /[^A-Za-z0-9._-]/g

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// A select option may list its choices directly or group them under a
// provider heading. Both shapes reach the same flat list.
function choiceRows(option) {
  const rows = Array.isArray(option?.options) ? option.options : []
  const flattened = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    if (Array.isArray(row.options)) {
      for (const nested of row.options) if (isRecord(nested)) flattened.push(nested)
    } else {
      flattened.push(row)
    }
  }
  return flattened
}

function safeIdPart(value) {
  const part = String(value == null ? '' : value).replace(UNSAFE_ID_CHARACTERS, '-')
  return part && part !== '-' ? part : ''
}

// `["provider","model"]` becomes `provider/model`. A value that is not a pair
// keeps its readable name, so a plain agent still gets a usable id.
function providerModelId(value) {
  if (typeof value !== 'string' || !value) return ''
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    return ''
  }
  if (!Array.isArray(parsed) || parsed.length < 2) return ''
  const parts = parsed.map(safeIdPart)
  return parts.every(Boolean) ? parts.join('/') : ''
}

function configModelOption(session) {
  const options = Array.isArray(session?.configOptions) ? session.configOptions : []
  const selects = options.filter(option => isRecord(option) && option.type === 'select')
  return selects.find(option => option.id === MODEL_OPTION_ID)
    || selects.find(option => option.category === MODEL_OPTION_ID)
    || null
}

// Returns `{ configId, availableModels, currentModelId, values }` where
// `values` maps each stable id back to the exact wire value.
function configModelState(session) {
  // An Agent that publishes the unstable model state keeps using it.
  if (Array.isArray(session?.models?.availableModels) && session.models.availableModels.length) {
    return null
  }
  const option = configModelOption(session)
  if (!option) return null

  const values = new Map()
  const availableModels = []
  for (const row of choiceRows(option)) {
    if (availableModels.length >= MAX_MODEL_CHOICES) break
    if (typeof row.value !== 'string' || !row.value) continue
    const modelId = providerModelId(row.value)
      || safeIdPart(row.value)
      || safeIdPart(row.name)
    if (!modelId || values.has(modelId)) continue
    values.set(modelId, row.value)
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : modelId
    const description = typeof row.description === 'string' ? row.description.trim() : ''
    availableModels.push(description ? { modelId, name, description } : { modelId, name })
  }
  if (!availableModels.length) return null

  const currentModelId = providerModelId(String(option.currentValue || ''))
    || safeIdPart(option.currentValue)
    || availableModels[0].modelId
  return {
    configId: String(option.id || MODEL_OPTION_ID),
    availableModels,
    currentModelId: values.has(currentModelId) ? currentModelId : availableModels[0].modelId,
    values,
  }
}

module.exports = { configModelOption, configModelState, providerModelId }
