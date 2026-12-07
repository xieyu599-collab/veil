const test = require('node:test')
const assert = require('node:assert/strict')

const {
  configModelOption,
  configModelState,
  providerModelId,
} = require('../../../src/agents/cli/acp-config-models.cjs')

// The shape DeepSeek Harness returns from session/new: one model select with
// provider-grouped choices and a JSON string current value.
const DSH_CONFIG = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: '["deepseek-official","deepseek-v4-flash"]',
    options: [{
      group: 'deepseek-official',
      name: 'DeepSeek',
      options: [
        { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
        { value: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro', description: 'Stronger reasoning.' },
      ],
    }],
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [{ value: 'off', name: 'Off' }, { value: 'high', name: 'High' }],
  },
]

test('a provider/model pair becomes one stable id', () => {
  assert.equal(providerModelId('["deepseek-official","deepseek-v4-flash"]'), 'deepseek-official/deepseek-v4-flash')
  assert.equal(providerModelId('["deepseek official","v4 pro"]'), 'deepseek-official/v4-pro')
  assert.equal(providerModelId('high'), '')
  assert.equal(providerModelId('not json'), '')
  assert.equal(providerModelId(''), '')
})

test('grouped config options become a switchable model list', () => {
  const state = configModelState({ configOptions: DSH_CONFIG })
  assert.ok(state)
  assert.equal(state.configId, 'model')
  assert.equal(state.currentModelId, 'deepseek-official/deepseek-v4-flash')
  assert.deepEqual(state.availableModels, [
    { modelId: 'deepseek-official/deepseek-v4-flash', name: 'deepseek-v4-flash' },
    { modelId: 'deepseek-official/deepseek-v4-pro', name: 'DeepSeek-V4-Pro', description: 'Stronger reasoning.' },
  ])
  // The exact wire value is kept for session/set_config_option.
  assert.equal(state.values.get('deepseek-official/deepseek-v4-pro'), '["deepseek-official","deepseek-v4-pro"]')
})

test('flat option lists and category-only model selects still resolve', () => {
  const state = configModelState({
    configOptions: [{
      id: 'primary',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'fast',
      options: [{ value: 'fast', name: 'Fast' }, { value: 'deep', name: 'Deep' }],
    }],
  })
  assert.ok(state)
  assert.equal(state.configId, 'primary')
  assert.equal(state.currentModelId, 'fast')
  assert.deepEqual(state.availableModels.map(model => model.modelId), ['fast', 'deep'])
})

test('the unstable models state keeps precedence', () => {
  assert.equal(configModelState({
    models: { availableModels: [{ modelId: 'legacy' }], currentModelId: 'legacy' },
    configOptions: DSH_CONFIG,
  }), null)
})

test('a response without a usable model option yields nothing', () => {
  assert.equal(configModelState({}), null)
  assert.equal(configModelState({ configOptions: [] }), null)
  assert.equal(configModelState({ configOptions: [DSH_CONFIG[1]] }), null)
  assert.equal(configModelState({
    configOptions: [{ id: 'model', type: 'select', currentValue: '', options: [] }],
  }), null)
  assert.equal(configModelOption({ configOptions: DSH_CONFIG }).id, 'model')
})

test('malformed choices are skipped instead of shifting the list', () => {
  const state = configModelState({
    configOptions: [{
      id: 'model',
      type: 'select',
      currentValue: '["p","m1"]',
      options: [
        null,
        { value: '' },
        { value: '["p","m1"]', name: 'M1' },
        { value: '["p","m1"]', name: 'Duplicate' },
        { value: '["p","m2"]' },
      ],
    }],
  })
  assert.ok(state)
  assert.deepEqual(state.availableModels.map(model => model.modelId), ['p/m1', 'p/m2'])
  assert.equal(state.availableModels[1].name, 'p/m2')
  assert.equal(state.currentModelId, 'p/m1')
})

test('the settings catalog reads configOptions when the unstable state is absent', () => {
  const { normalizeAcpModels } = require('../../../src/agents/native-model-catalog.cjs')

  assert.deepEqual(
    normalizeAcpModels({ configOptions: DSH_CONFIG }).map(model => [model.id, model.name, model.default]),
    [
      ['deepseek-official/deepseek-v4-flash', 'DeepSeek · deepseek-v4-flash', true],
      ['deepseek-official/deepseek-v4-pro', 'DeepSeek · DeepSeek-V4-Pro', false],
    ],
  )
  assert.deepEqual(normalizeAcpModels({ configOptions: [] }), [])
  assert.deepEqual(normalizeAcpModels({}), [])
})
