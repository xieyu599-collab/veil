import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PersonalMemorySettings from '../../components/PersonalMemorySettings.vue'
import { locale } from '../../i18n.js'
let wrapper
afterEach(() => { wrapper?.unmount(); delete window.veilDesktop; vi.useRealTimers() })
function fixture() {
  locale.value = 'zh'
  const state = { settings: { enabled: false, summariesEnabled: false, model: '', excludedGroupIds: [] },
    dataDirectory: 'E:\\Veil-data', status: 'idle', summaryCount: 0, pendingCount: 1, groups: [{ id: 'source', name: 'Arm' }], summaries: [] }
  const api = { get: vi.fn(async () => state), catalog: vi.fn(async () => [{ id: 'qwen3.5:4b' }]),
    save: vi.fn(async settings => ({ ...state, settings })), run: vi.fn(async () => ({ ...state, status: 'processing' })), openFolder: vi.fn(async () => '') }
  window.veilDesktop = { personalMemory: api }
  wrapper = mount(PersonalMemorySettings)
  return { api, state }
}
it('saves global memory, a local model and exclusions without selecting source conversations', async () => {
  const { api } = fixture(); await flushPromises()
  expect(wrapper.text()).toContain('E:\\Veil-data')
  const boxes = wrapper.findAll('input[type=checkbox]')
  await boxes[0].setValue(true); await boxes[1].setValue(true); await boxes[2].setValue(true)
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(api.save).toHaveBeenCalledWith({ enabled: true, summariesEnabled: true, model: 'qwen3.5:4b', excludedGroupIds: ['source'] })
  expect(wrapper.text()).toContain('设置已保存')
  await wrapper.findAll('button').find(button => button.text() === '立即整理一批').trigger('click'); await flushPromises()
  expect(api.run).toHaveBeenCalledOnce()
  expect(wrapper.text()).toContain('本地模型整理中')
})
it('reports an unavailable local model and preserves unsaved edits during status polling', async () => {
  vi.useFakeTimers()
  const { api } = fixture(); await flushPromises()
  api.catalog.mockRejectedValue(new Error('offline'))
  await wrapper.findAll('button').find(button => button.text() === '刷新模型').trigger('click'); await flushPromises()
  expect(wrapper.text()).toContain('不会改用云端模型')
  await wrapper.findAll('input[type=checkbox]')[0].setValue(true)
  await vi.advanceTimersByTimeAsync(5000); await flushPromises()
  expect(wrapper.findAll('input[type=checkbox]')[0].element.checked).toBe(true)
  api.save.mockRejectedValue(new Error('failed'))
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(wrapper.get('[role=alert]').text()).toContain('无法读取或保存')
})
it('distinguishes invalid output and deferred batches from an unavailable model', async () => {
  const { api, state } = fixture(); await flushPromises()
  api.get.mockResolvedValue({ ...state, status: 'waiting', errorCode: 'output', deferredCount: 2, partialCount: 1 })
  wrapper.unmount(); wrapper = mount(PersonalMemorySettings); await flushPromises()
  expect(wrapper.text()).toContain('失败批次等待重试')
  expect(wrapper.text()).toContain('其他批次会继续整理')
  expect(wrapper.text()).toContain('2 个失败批次')
  expect(wrapper.text()).toContain('1 批已有部分草稿，仍计入待整理数量')
  locale.value = 'en'; await flushPromises()
  expect(wrapper.text()).toContain('1 batches have partial drafts')
})
