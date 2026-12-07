import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PixelBlast from '../../components/PixelBlast.vue'

const gpu = vi.hoisted(() => ({ renderers: [], geometries: [], materials: [], failMaterial: false }))
vi.mock('three', () => ({
  WebGLRenderer: class {
    constructor(options) {
      this.options = options
      this.domElement = options.canvas
      this.ratio = 1
      this.setClearAlpha = vi.fn()
      this.setPixelRatio = vi.fn(value => { this.ratio = value })
      this.getPixelRatio = () => this.ratio
      this.setSize = (width, height) => { this.domElement.width = width * this.ratio; this.domElement.height = height * this.ratio }
      this.render = vi.fn()
      this.dispose = vi.fn()
      this.forceContextLoss = vi.fn()
      gpu.renderers.push(this)
    }
  },
  ShaderMaterial: class {
    constructor(options) {
      if (gpu.failMaterial) throw new Error('Shader unavailable')
      this.uniforms = options.uniforms
      this.dispose = vi.fn()
      gpu.materials.push(this)
    }
  },
  PlaneGeometry: class { constructor() { this.dispose = vi.fn(); gpu.geometries.push(this) } },
  Scene: class { add() {} },
  OrthographicCamera: class {},
  Mesh: class {},
  Color: class { set() {} },
  Vector2: class { set() {} },
  GLSL3: 'GLSL3',
}))

let frames
let frameId
let observer
let now
let reduced
let hidden
function tick(time) {
  now = time
  const callbacks = [...frames.values()]
  frames.clear()
  callbacks.forEach(callback => callback(time))
}
beforeEach(() => {
  gpu.renderers.length = gpu.materials.length = gpu.geometries.length = 0
  gpu.failMaterial = false
  frames = new Map()
  frameId = now = 0
  reduced = hidden = false
  vi.stubGlobal('WebGL2RenderingContext', class {})
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.stubGlobal('requestAnimationFrame', callback => { frames.set(++frameId, callback); return frameId })
  vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { this.callback = callback; this.observe = vi.fn(); this.disconnect = vi.fn(); observer = this }
  })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2880)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1800)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('startup WebGL lifecycle', () => {
  it('caps drawing resolution and frame rate, pauses hidden drawing and releases GPU resources', async () => {
    const wrapper = mount(PixelBlast)
    await flushPromises()
    const renderer = gpu.renderers[0]
    expect(renderer.getPixelRatio()).toBe(0.5)
    expect(renderer.domElement.width).toBe(1440)
    tick(10)
    expect(renderer.render).not.toHaveBeenCalled()
    tick(34)
    expect(renderer.render).toHaveBeenCalledTimes(1)
    tick(50)
    expect(renderer.render).toHaveBeenCalledTimes(1)
    tick(68)
    expect(renderer.render).toHaveBeenCalledTimes(2)
    hidden = true
    tick(150)
    expect(renderer.render).toHaveBeenCalledTimes(2)
    hidden = false
    tick(200)
    expect(renderer.render).toHaveBeenCalledTimes(3)
    await wrapper.setProps({ theme: 'dark' })
    wrapper.unmount()
    expect(frames.size).toBe(0)
    expect(observer.disconnect).toHaveBeenCalledOnce()
    expect(renderer.dispose).toHaveBeenCalledOnce()
    expect(renderer.forceContextLoss).toHaveBeenCalledOnce()
    expect(gpu.materials[0].dispose).toHaveBeenCalledOnce()
    expect(gpu.geometries[0].dispose).toHaveBeenCalledOnce()
  })

  it('renders one static frame with reduced motion', async () => {
    reduced = true
    const wrapper = mount(PixelBlast)
    await flushPromises()
    tick(34)
    tick(100)
    expect(gpu.renderers[0].render).toHaveBeenCalledOnce()
    expect(frames.size).toBe(0)
    wrapper.unmount()
  })

  it('keeps a static fallback without WebGL and releases a partially initialized renderer on failure', async () => {
    vi.stubGlobal('WebGL2RenderingContext', undefined)
    const unsupported = mount(PixelBlast)
    await flushPromises()
    expect(gpu.renderers).toHaveLength(0)
    expect(unsupported.find('.pixel-blast-fallback').exists()).toBe(true)
    unsupported.unmount()
    vi.stubGlobal('WebGL2RenderingContext', class {})
    gpu.failMaterial = true
    const failed = mount(PixelBlast)
    await flushPromises()
    expect(failed.classes()).not.toContain('pixel-blast-ready')
    expect(gpu.renderers[0].dispose).toHaveBeenCalledOnce()
    expect(gpu.renderers[0].forceContextLoss).toHaveBeenCalledOnce()
    expect(frames.size).toBe(0)
    failed.unmount()
  })
})
