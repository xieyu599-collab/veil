import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Workspace from '../../components/HarnessNativeWorkspace.vue'
let wrapper
function setup(show = () => Promise.resolve({ ready: true })) {
  const api = { showNative: vi.fn(show), resizeNative: vi.fn().mockResolvedValue(), hideNative: vi.fn().mockResolvedValue(), appendQuote: vi.fn().mockResolvedValue(true) }
  window.veilDesktop = { harnessSessions: api }
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  wrapper = mount(Workspace)
  return api
}
afterEach(() => { wrapper?.unmount(); delete window.veilDesktop; vi.unstubAllGlobals() })

it('automatically recovers from a startup timeout without resending any chat',async()=>{
  vi.useFakeTimers()
  try {
    const api=setup(()=>Promise.reject(Error('HARNESS_START_TIMEOUT')))
    await flushPromises()
    api.showNative.mockResolvedValueOnce({ready:true})
    await vi.advanceTimersByTimeAsync(5000);await flushPromises()
    expect(api.showNative).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  } finally {vi.useRealTimers()}
})

it('stops automatic retries after three attempts',async()=>{
  vi.useFakeTimers()
  try {
    const api=setup(()=>Promise.reject(Error('HARNESS_LOAD_FAILED')))
    await flushPromises()
    for(let i=0;i<5;i++){await vi.advanceTimersByTimeAsync(5000);await flushPromises()}
    expect(api.showNative).toHaveBeenCalledTimes(4)
  }finally{wrapper.unmount();vi.useRealTimers()}
})

it('opens automatically and resumes after an overlay without an extra button', async () => {
  const api = setup()
  await flushPromises()
  expect(api.showNative).toHaveBeenCalledOnce()
  expect(wrapper.find('.native-host p').exists()).toBe(false)
  expect(wrapper.find('button').exists()).toBe(false)
  await wrapper.setProps({blocked:true}); await flushPromises()
  expect(api.hideNative).toHaveBeenCalledOnce()
  await wrapper.setProps({ blocked: false }); await flushPromises()
  expect(api.showNative).toHaveBeenCalledTimes(2)
  expect(wrapper.find('button').exists()).toBe(false)
})

it('shows a retry only when loading fails and recovers without leaving the workspace', async () => {
  const api = setup(() => Promise.reject(new Error('unavailable')))
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  api.showNative.mockResolvedValueOnce({ ready: true })
  await wrapper.get('button').trigger('click'); await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('waits for native suspension before allowing overlays and releases the snapshot on resume', async () => {
  const api = setup()
  let finish
  api.suspendNative = vi.fn(() => new Promise(resolve => { finish = resolve }))
  await flushPromises()
  await wrapper.setProps({ blocked: true })
  expect(wrapper.emitted('occlusion-ready').at(-1)).toEqual([false])
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  finish({ previewDataUrl: 'data:image/png;base64,AQID' })
  await flushPromises()
  expect(wrapper.get('.native-overlay-snapshot').attributes('src')).toBe('data:image/png;base64,AQID')
  expect(wrapper.emitted('occlusion-ready').at(-1)).toEqual([true])
  expect(api.hideNative).not.toHaveBeenCalled()
  await wrapper.setProps({ blocked: false }); await flushPromises()
  expect(api.showNative).toHaveBeenCalledTimes(2)
  expect(wrapper.find('.native-overlay-snapshot').exists()).toBe(false)
})

it('ignores a stale capture when an overlay closes before suspension finishes', async () => {
  const api = setup()
  let finish
  api.suspendNative = vi.fn(() => new Promise(resolve => { finish = resolve }))
  await flushPromises()
  await wrapper.setProps({ blocked: true })
  await wrapper.setProps({ blocked: false }); await flushPromises()
  finish({ previewDataUrl: 'data:image/png;base64,AQID' }); await flushPromises()
  expect(wrapper.find('.native-overlay-snapshot').exists()).toBe(false)
  expect(wrapper.emitted('occlusion-ready').some(([value]) => value)).toBe(false)
  expect(api.hideNative).not.toHaveBeenCalled()
  expect(api.showNative).toHaveBeenCalledTimes(2)
})

it('uses hide on capture failure and does not show an overlay when hiding also fails', async () => {
  const api = setup()
  api.suspendNative = vi.fn().mockRejectedValue(new Error('capture failed'))
  api.hideNative.mockRejectedValueOnce(new Error('hide failed'))
  await flushPromises()
  await wrapper.setProps({ blocked: true }); await flushPromises()
  expect(wrapper.emitted('occlusion-ready').at(-1)).toEqual([false])
  await wrapper.setProps({ blocked: false }); await flushPromises()
  await wrapper.setProps({ blocked: true }); await flushPromises()
  expect(wrapper.emitted('occlusion-ready').at(-1)).toEqual([true])
  expect(wrapper.find('.native-overlay-snapshot').exists()).toBe(false)
})

it('does not attach a view after the workspace was unmounted during startup', async () => {
  const api = setup()
  wrapper.unmount()
  await flushPromises()
  expect(api.showNative).not.toHaveBeenCalled()
  expect(api.hideNative).toHaveBeenCalledOnce()
})

it('waits for native startup before appending and rejects hidden or disposed composers', async () => {
  let finish
  const api = setup(() => new Promise(resolve => { finish = resolve }))
  await nextTick()
  const pending = wrapper.vm.appendQuote('Quoted answer')
  await flushPromises()
  expect(api.appendQuote).not.toHaveBeenCalled()
  finish({ ready: true }); await pending
  expect(api.showNative).toHaveBeenCalledOnce()
  expect(api.appendQuote).toHaveBeenCalledWith('Quoted answer')
  await wrapper.setProps({ blocked: true })
  await expect(wrapper.vm.appendQuote('Hidden')).rejects.toThrow('HARNESS_QUOTE_UNAVAILABLE')
  const append = wrapper.vm.appendQuote
  wrapper.unmount()
  await expect(append('Disposed')).rejects.toThrow('HARNESS_QUOTE_UNAVAILABLE')
  expect(api.appendQuote).toHaveBeenCalledOnce()
})

it('coalesces resize bursts, skips unchanged bounds, and cancels work when hidden', async () => {
  const api = setup()
  let resize, frameId = 0
  const frames = new Map()
  vi.stubGlobal('ResizeObserver', class { constructor(callback) { resize = callback } observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', callback => { frames.set(++frameId, callback); return frameId })
  vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
  const flushFrame = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()) }
  await flushPromises()
  const host = wrapper.get('.native-host').element
  let width = 800
  vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 50, width, height: 550 }))
  resize(); resize(); resize()
  expect(frames.size).toBe(1)
  flushFrame()
  expect(api.resizeNative).toHaveBeenCalledTimes(1)
  expect(api.resizeNative).toHaveBeenLastCalledWith({ x: 0, y: 50, width: 800, height: 550 })
  resize(); flushFrame()
  expect(api.resizeNative).toHaveBeenCalledTimes(1)
  width = 620
  resize(); resize(); flushFrame()
  expect(api.resizeNative).toHaveBeenCalledTimes(2)
  width = 500
  resize()
  await wrapper.setProps({ blocked: true }); await flushPromises()
  expect(frames.size).toBe(0)
  expect(api.resizeNative).toHaveBeenCalledTimes(2)
})

it('does not treat a cancelled native show as a ready workspace', async () => {
  setup(() => Promise.resolve())
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
})

it('updates dimensions that changed while native startup was pending', async () => {
  let finish, runFrame
  const api = setup(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('requestAnimationFrame', callback => { runFrame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  await flushPromises()
  vi.spyOn(wrapper.get('.native-host').element, 'getBoundingClientRect')
    .mockReturnValue({ x: 240, y: 70, width: 900, height: 640 })
  finish({ ready: true }); await flushPromises()
  runFrame()
  expect(api.resizeNative).toHaveBeenCalledWith({ x: 240, y: 70, width: 900, height: 640 })
})
