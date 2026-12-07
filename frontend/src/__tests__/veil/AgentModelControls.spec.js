import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AgentModelControls from '../../components/AgentModelControls.vue'
import { locale } from '../../i18n.js'
import { useAgentModels } from '../../composables/useAgentModels.js'
import { chooseSelect } from './select-test-helpers.js'

let wrapper
let sequence = 0
const catalogs = {
  account: [{ id: 'native-a', name: 'Account A', efforts: ['low', 'high'] }],
  relay: [{ id: 'relay-a', name: 'Relay A', efforts: [] }],
  claude: [{ id: 'native-b', name: 'Claude B', efforts: [] }],
}
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop })
function setup(props = {}, reject = false) {
  locale.value = 'en'
  const get = vi.fn(async query => ({ kind: query.kind, source: query.source || '', supported: true,
    models: catalogs[query.source || query.kind] || [], modelId: '', effort: '', inherited: Boolean(query.groupId) }))
  const set = vi.fn(async query => {
    if (reject) throw new Error('unavailable')
    return { ...await get(query), ...query, inherited: query.inherit === true }
  })
  window.veilDesktop = { agentModels: { get, set } }
  wrapper = mount(AgentModelControls, { props: { kinds: ['codex'], groupId: `model-ui-${++sequence}`, ...props } })
  return { get, set }
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function setupPendingHermes() {
  locale.value = 'en'
  const read = deferred(), write = deferred()
  const get = vi.fn(() => read.promise), set = vi.fn(() => write.promise)
  const groupId = `pending-hermes-${++sequence}`
  window.veilDesktop = { agentModels: { get, set } }
  wrapper = mount(AgentModelControls, { props: { kinds: ['hermes'], groupId } })
  return { read, write, get, set, query: { kind: 'hermes', groupId } }
}
const hermesCatalog = source => ({ kind: 'hermes', source, supported: true, inherited: true,
  models: [{ id: source === 'local' ? 'qwen3.5:4b' : 'deepseek-flash', name: source === 'local' ? 'Qwen local' : 'DeepSeek online', efforts: [] }],
  ...(source === 'local' ? { runtimeStatus: 'ready' } : {}) })
describe('Agent model controls', () => {
  it('pins a linked Codex conversation to its relay model catalog', async () => {
    locale.value = 'en'
    const get = vi.fn(async query => ({ kind: 'codex', source: query.source, supported: true, models: catalogs[query.source] || [], modelId: '' }))
    window.veilDesktop = { agentModels: { get }, codexDesktop: { status: vi.fn().mockResolvedValue({ linked: true, source: 'relay' }) } }
    wrapper = mount(AgentModelControls, { props: { kinds: ['codex'], groupId: 'pinned-relay' } })
    await flushPromises()
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'relay' }))
    expect(wrapper.get('.agent-model-source').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.agent-model-source').text()).toContain('Relay')
  })
  it('selects WorkBuddy native and custom models during streaming without changing the active turn', async () => {
    const { get, set } = setup({ kinds: ['workbuddy'], running: true })
    await flushPromises()
    get.mockImplementation(async query => ({ kind: query.kind, source: '', supported: true, inherited: true,
      warning: 'native-unavailable', models: [
        { id: 'native-a', name: 'Native A', modelSource: 'native', efforts: [] },
        { id: 'local-a', name: 'Local A', modelSource: 'custom', efforts: [] },
      ] }))
    await wrapper.get('[aria-label="Refresh model catalog"]').trigger('click'); await flushPromises()
    const select = wrapper.get('.agent-model-select')
    expect(select.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Built-in models are temporarily unavailable')
    await chooseSelect(select, 'native-a')
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'workbuddy', modelId: 'native-a', inherit: false }))
    await chooseSelect(select, 'local-a')
    expect(select.text()).toContain('Local A · Custom')
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'local-a' }))
    expect(wrapper.text()).toContain('next')
    expect(wrapper.find('.agent-model-effort').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Add model"]').exists()).toBe(false)
  })
  it.each(['before', 'after'])('recovers when the catalog finishes %s a rejected mode save', async order => {
    const { read, write } = setupPendingHermes()
    await chooseSelect(wrapper.get('.agent-model-source'), 'local')
    expect(wrapper.get('.agent-model-source').attributes('disabled')).toBeDefined()
    if (order === 'before') {
      read.resolve(hermesCatalog('online')); await flushPromises()
      expect(wrapper.get('.agent-model-source').attributes('disabled')).toBeDefined()
    }
    write.reject(new Error('LOCAL_MODEL_REQUEST_INVALID')); await flushPromises()
    if (order === 'after') { read.resolve(hermesCatalog('online')); await flushPromises() }
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
    expect(wrapper.get('.agent-model-source').text()).toContain('Online')
    expect(wrapper.get('.agent-model-select').text()).not.toContain('Loading')
    expect(wrapper.get('.agent-model-select').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[aria-label="Refresh model catalog"]').attributes('disabled')).toBeUndefined()
  })
  it('allows retry when both the pending catalog and mode save fail', async () => {
    const { read, write, get } = setupPendingHermes()
    await chooseSelect(wrapper.get('.agent-model-source'), 'local')
    write.reject(new Error('unavailable')); await flushPromises()
    read.reject(new Error('unavailable')); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
    expect(wrapper.get('[aria-label="Refresh model catalog"]').attributes('disabled')).toBeUndefined()
    get.mockResolvedValue(hermesCatalog('online'))
    await wrapper.get('[aria-label="Refresh model catalog"]').trigger('click'); await flushPromises()
    expect(wrapper.get('.agent-model-select').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('.agent-model-source').text()).toContain('Online')
  })
  it('keeps the saved local mode and can refresh before the old online catalog finishes', async () => {
    const { read, write, get, query } = setupPendingHermes()
    await chooseSelect(wrapper.get('.agent-model-source'), 'local')
    write.resolve(hermesCatalog('local')); await flushPromises()
    expect(wrapper.get('.agent-model-source').text()).toContain('Yu · Local')
    const refresh = deferred()
    get.mockImplementation(() => refresh.promise)
    await wrapper.get('[aria-label="Refresh model catalog"]').trigger('click')
    expect(get).toHaveBeenCalledTimes(2)
    read.resolve(hermesCatalog('online')); await flushPromises()
    expect(wrapper.get('.agent-model-source').text()).toContain('Yu · Local')
    // Settling the old read must not remove the newer in-flight request.
    const joined = useAgentModels().load(query, true)
    expect(get).toHaveBeenCalledTimes(2)
    refresh.resolve(hermesCatalog('local')); await joined; await flushPromises()
    expect(wrapper.get('.agent-model-source').text()).toContain('Yu · Local')
    expect(wrapper.get('.agent-model-select').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
  it('switches Hermes profiles without exposing environment overrides and keeps the next-send hint', async () => {
    const { get, set } = setup({ kinds: ['hermes'], running: true })
    get.mockImplementation(async query => ({ kind: 'hermes', source: 'online', supported: true, models: [], inherited: true }))
    set.mockImplementation(async query => ({ kind: 'hermes', source: query.mode, supported: true,
      models: [{ id: 'qwen3.5:4b', name: 'qwen3.5:4b', efforts: [] }], nativeModel: 'qwen3.5:4b', inherited: true, runtimeStatus: 'ready' }))
    await flushPromises()
    expect(wrapper.get('.agent-model-source').text()).toContain('Online')
    await chooseSelect(wrapper.get('.agent-model-source'), 'local')
    expect(set).toHaveBeenLastCalledWith({ kind: 'hermes', groupId: expect.any(String), mode: 'local' })
    expect(wrapper.get('.agent-model-source').text()).toContain('Yu · Local')
    expect(wrapper.text()).toContain('Local model ready')
    expect(wrapper.text()).toContain('Changes apply to the next send')
  })
  it('uses the consultation-scoped model bridge in independent Hermes windows', async () => {
    locale.value = 'en'
    const get = vi.fn(async () => ({ kind: 'hermes', source: 'local', supported: true, models: [], runtimeStatus: 'idle' }))
    window.veilDesktop = { consultation: { agentModels: { get, set: vi.fn() } } }
    wrapper = mount(AgentModelControls, { props: { kinds: ['hermes'], groupId: `popup-${++sequence}` } })
    await flushPromises()
    expect(get).toHaveBeenCalledWith({ kind: 'hermes', groupId: expect.any(String) })
    expect(wrapper.get('.agent-model-source').text()).toContain('Yu · Local')
  })
  it('shows the native Harness route separately from a deferred choice and refreshes after streaming', async () => {
    const { get, set } = setup({ kinds: ['deepseek-harness'], compact: true })
    get.mockImplementation(async query => ({ kind: query.kind, source: '', supported: true, nativeSession: true,
      nativeModel: 'official/flash', nativeFollow: true, modelId: 'official/flash', effort: 'off', inherited: false,
      models: [{ id: 'official/flash', name: 'Official · Flash', efforts: ['off', 'high'] }, { id: 'relay/gpt', name: 'Relay · GPT', efforts: [] }] }))
    await flushPromises()
    await wrapper.get('.agent-model-trigger').trigger('click'); await flushPromises()
    expect(wrapper.get('.agent-model-select').attributes('data-value')).toBe('')
    expect(wrapper.get('.agent-model-native').text()).toContain('Official · Flash')
    expect(wrapper.get('.agent-model-effort').text()).toContain('Off')
    await chooseSelect(wrapper.get('.agent-model-select'), 'relay/gpt')
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ kind: 'deepseek-harness', modelId: 'relay/gpt', inherit: false }))
    expect(wrapper.get('.agent-model-native').text()).toContain('Official · Flash')
    const count = get.mock.calls.length
    await wrapper.setProps({ running: true }); await wrapper.setProps({ running: false }); await flushPromises()
    expect(get.mock.calls.length).toBeGreaterThan(count)
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }))
  })
  it('refreshes catalogs and saves a validated custom model without a provider override', async () => {
    const { set, get } = setup(); await flushPromises()
    await wrapper.get('[aria-label="Refresh model catalog"]').trigger('click')
    await flushPromises()
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }))
    await wrapper.get('[aria-label="Add model"]').trigger('click')
    await wrapper.get('.custom-model-form input').setValue('bad model')
    await wrapper.get('.custom-model-form').trigger('submit')
    expect(set).not.toHaveBeenCalled()
    await wrapper.get('.custom-model-form input').setValue('provider/new-model')
    await wrapper.get('.custom-model-form').trigger('submit')
    await flushPromises()
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'provider/new-model', custom: true, effort: '' }))
    expect(wrapper.get('.agent-model-select').text()).toContain('provider/new-model')
    expect(wrapper.find('.custom-model-form').exists()).toBe(false)
  })
  it('keeps source catalogs separate and exposes reasoning only for supported selected models', async () => {
    const { set, get } = setup(); await flushPromises()
    expect(wrapper.get('.agent-model-source').text()).toContain('ChatGPT account')
    expect(wrapper.find('.agent-model-effort').exists()).toBe(false)
    await chooseSelect(wrapper.get('.agent-model-select'), 'native-a')
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'account', modelId: 'native-a', effort: '', inherit: false }))
    await chooseSelect(wrapper.get('.agent-model-effort'), 'high')
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'native-a', effort: 'high' }))
    await chooseSelect(wrapper.get('.agent-model-source'), 'relay')
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'relay' }))
    expect(wrapper.find('.agent-model-effort').exists()).toBe(false)
    const count = get.mock.calls.length
    await chooseSelect(wrapper.get('.agent-model-source'), 'account')
    expect(get.mock.calls).toHaveLength(count)
  })
  it('lets a running task keep executing while the next-send selection changes', async () => {
    setup({ kinds: ['claude'], running: true }); await flushPromises()
    expect(wrapper.text()).toContain('Changes apply to the next send')
    expect(wrapper.get('.agent-model-select').attributes('disabled')).toBeUndefined()
    await chooseSelect(wrapper.get('.agent-model-select'), 'native-b')
    expect(wrapper.get('.agent-model-select').attributes('data-value')).toBe('native-b')
  })
  it('preserves selection and reports failed writes', async () => {
    setup({ kinds: ['claude'] }, true); await flushPromises()
    await chooseSelect(wrapper.get('.agent-model-select'), 'native-b')
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
    expect(wrapper.get('.agent-model-select').attributes('data-value')).toBe('__inherit__')
  })
  it('supports per-Agent selections and conversation inheritance', async () => {
    const { set } = setup({ kinds: ['claude', 'codex'] }); await flushPromises()
    expect(wrapper.findAll('.agent-model-row')).toHaveLength(2)
    await chooseSelect(wrapper.findAll('.agent-model-select')[0], 'native-b')
    await chooseSelect(wrapper.findAll('.agent-model-select')[0], '__inherit__')
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'claude', inherit: true }))
  })
  it('does not render desktop controls without the narrow preload API', async () => {
    delete window.veilDesktop
    wrapper = mount(AgentModelControls, { props: { kinds: ['codex'] } })
    expect(wrapper.find('.agent-model-controls').exists()).toBe(false)
  })
  it('keeps conversation model controls tucked into an accessible popover', async () => {
    const { set } = setup({ kinds: ['claude', 'codex'], compact: true }); await flushPromises()
    expect(wrapper.find('.agent-model-trigger').exists()).toBe(true)
    expect(wrapper.find('.agent-model-popover').exists()).toBe(false)
    await wrapper.get('.agent-model-trigger').trigger('click')
    expect(wrapper.findAll('.agent-model-row')).toHaveLength(2)
    expect(wrapper.get('.agent-model-source').exists()).toBe(true)
    await chooseSelect(wrapper.findAll('.agent-model-select')[1], 'native-a')
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ kind: 'codex', modelId: 'native-a' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.agent-model-popover').exists()).toBe(false)
    await wrapper.get('.agent-model-trigger').trigger('click')
    await document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(wrapper.find('.agent-model-popover').exists()).toBe(false)
  })
  it('saves global defaults from Agent settings without a conversation override', async () => {
    const { set } = setup({ kinds: ['claude'], groupId: '', settings: true }); await flushPromises()
    expect(wrapper.text()).toContain('Default model for new tasks')
    expect(wrapper.text()).not.toContain('Use default settings')
    await chooseSelect(wrapper.get('.agent-model-select'), 'native-b')
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ groupId: '', kind: 'claude', modelId: 'native-b' }))
  })
})
