import { afterEach, describe, expect, it, vi } from 'vitest'
import { contourArrival, contourGeometry, contourResolution } from '../../../preview/startup/clarity.js'
import { createContours } from '../../../preview/startup/contours.js'

const cleanups = []
afterEach(() => {
  cleanups.splice(0).forEach(dispose => dispose())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('isolated particle clarity preview', () => {
  it('retains the current 720p budget while independently capping the clear layer at 1080p', () => {
    expect(contourResolution(1920, 1080, 1.5, 'current')).toMatchObject({ width: 1280, height: 720 })
    expect(contourResolution(1920, 1080, 1.5)).toMatchObject({ width: 1920, height: 1080 })
    expect(contourResolution(960, 540, 1.5)).toMatchObject({ width: 1440, height: 810 })
    for (const [w, h, dpr] of [[3840, 2160, 2], [3440, 1440, 1], [800, 1400, 3], [720, 400, 4]]) {
      const size = contourResolution(w, h, dpr)
      expect(size.width).toBeLessThanOrEqual(1920)
      expect(size.height).toBeLessThanOrEqual(1080)
      expect(size.width / size.height).toBeCloseTo(w / h, 2)
    }
    expect(contourResolution(Infinity, NaN, 0)).toMatchObject({ width: 1, height: 1 })
  })

  it('uses the same points, directions and scatter for both geometries and preserves arrival timing', () => {
    const points = [[480, 270, 1, 0], [100, 120, 0, 1]]
    const current = contourGeometry(points, false), clear = contourGeometry(points, true)
    expect(current.length).toBe(2 * 2 * 8)
    expect(clear.length).toBe(2 * 6 * 8)
    for (let point = 0; point < 2; point++) {
      for (let corner = 0; corner < 6; corner++) {
        expect([...clear.slice((point * 6 + corner) * 8, (point * 6 + corner) * 8 + 6)])
          .toEqual([...current.slice(point * 2 * 8, point * 2 * 8 + 6)])
      }
    }
    expect([4180, 5080, 6130, 7180, 8080].map(contourArrival)).toEqual([0, 0, .5, 1, 1])
  })

  function fixture({ hardware = true, failShader = false } = {}) {
    document.body.innerHTML = '<section><canvas></canvas></section>'
    const stage = document.querySelector('section'), canvas = stage.querySelector('canvas')
    stage.getBoundingClientRect = () => ({ width: 1920, height: 1080 })
    let resize
    const observer = { observe: vi.fn(), disconnect: vi.fn() }
    vi.stubGlobal('ResizeObserver', class { constructor(callback) { resize = callback; return observer } })
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const gl = new Proxy({
      getExtension: vi.fn(() => null), getShaderParameter: () => !failShader, getProgramParameter: () => true,
      getAttribLocation: () => 0, getUniformLocation: (_program, name) => name,
      createProgram: () => ({}), createShader: () => ({}), createBuffer: () => ({}), LINES: 1, TRIANGLES: 4,
    }, { get(target, key) { return target[key] ??= vi.fn() } })
    const context = { clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(type => type === 'webgl' ? hardware ? gl : null : context)
    const renderer = createContours(canvas, stage)
    cleanups.push(renderer.dispose)
    return { renderer, gl, context, stage, observer, resize: () => resize() }
  }

  it('uploads geometry once, caches the assembled contour, and redraws when changing detail or seeking back', () => {
    const { renderer, gl } = fixture()
    expect(renderer.stats()).toMatchObject({ renderer: 'webgl', mode: 'clear', width: 1920, height: 1080 })
    expect(gl.bufferData).toHaveBeenCalledTimes(2)
    renderer.draw(7430)
    const count = gl.drawArrays.mock.calls.length
    renderer.draw(7900)
    expect(gl.drawArrays).toHaveBeenCalledTimes(count)
    expect(renderer.setMode('current')).toBe(true)
    expect(renderer.stats()).toMatchObject({ mode: 'current', width: 1280, height: 720, arrival: 1 })
    expect(gl.drawArrays.mock.lastCall[0]).toBe(gl.LINES)
    renderer.draw(5800); renderer.draw(7900)
    expect(renderer.stats().arrival).toBe(1)
    renderer.setMode('clear')
    expect(gl.drawArrays.mock.lastCall[0]).toBe(gl.TRIANGLES)
    expect(gl.bufferData).toHaveBeenCalledTimes(2)
    expect(renderer.setMode('invalid')).toBe(false)
  })

  it('coalesces resize work, releases native resources and stops drawing after disposal', () => {
    const { renderer, gl, observer, resize } = fixture()
    resize(); resize(); resize()
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    renderer.dispose()
    const count = gl.drawArrays.mock.calls.length
    renderer.draw(6000); renderer.setMode('current')
    expect(gl.drawArrays).toHaveBeenCalledTimes(count)
    expect(observer.disconnect).toHaveBeenCalled()
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  })

  it.each([{ hardware: false }, { failShader: true }])('keeps a readable 2D fallback when hardware setup is unavailable: %j', options => {
    const { renderer, stage, context } = fixture(options)
    renderer.draw(6600)
    expect(renderer.stats().renderer).toBe('canvas2d')
    expect(stage.querySelector('canvas').dataset.renderer).toBe('canvas2d')
    expect(context.stroke).toHaveBeenCalled()
  })

  it('keeps the preview available if the GPU context is lost during playback', () => {
    const { renderer, stage, context } = fixture()
    renderer.draw(6600)
    const event = new Event('webglcontextlost', { cancelable: true })
    stage.querySelector('canvas').dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(renderer.stats()).toMatchObject({ renderer: 'canvas2d', fallbackReason: 'context-lost', arrival: contourArrival(6600) })
    expect(context.stroke).toHaveBeenCalled()
    renderer.setMode('current')
    expect(renderer.stats()).toMatchObject({ width: 1280, height: 720 })
  })
})
