import '../../public/startup/portrait-contours.js'
import { contourArrival, contourGeometry, contourResolution } from './clarity.js'

// Independent preview only. Both modes keep production's original points,
// scatter and arrival formula; backgrounds remain separate static CSS layers.
const points = window.__CO_WORKER_CONTOURS__ || []
const geometry = points.map(([x, y, horizontal, vertical], index) => {
  const angle = Math.atan2(horizontal, -vertical)
  return { x, y, dx: Math.sin(index * 2.399) * 95, dy: Math.cos(index * 2.399) * 70,
    tx: Math.cos(angle) * 2, ty: Math.sin(angle) * 2 }
})

export function createContours(canvas, stage) {
  let width = 1, height = 1, ratio = 1, cover = 1, mode = 'clear'
  let lastArrival = -1, lastElapsed = null, resizeFrame = 0, disposed = false
  let gl = null, context = null, program = null, shaders = [], buffers = []
  let locations, uniforms, draws = 0, submitMs = 0
  let fallbackReason = ''
  function release() {
    if (!gl) return
    buffers.forEach(buffer => gl.deleteBuffer(buffer))
    shaders.forEach(shader => gl.deleteShader(shader))
    if (program) gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    buffers = []; shaders = []; program = null; gl = null
  }
  function fallback() {
    const replacement = canvas.cloneNode(false)
    canvas.replaceWith(replacement)
    canvas = replacement
    release()
    context = canvas.getContext('2d', { alpha: true })
    canvas.dataset.renderer = 'canvas2d'
  }
  try {
    gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
    if (!gl) throw new Error('No hardware WebGL')
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    if (debug && /swiftshader|software|llvmpipe/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))) throw new Error('Software WebGL')
    program = gl.createProgram()
    const sources = [
      `precision highp float;
       attribute vec2 a_point; attribute vec2 a_scatter; attribute vec2 a_direction; attribute vec2 a_corner;
       uniform vec2 u_viewport; uniform float u_arrival; uniform mediump float u_clear; uniform mediump float u_aa;
       varying mediump vec2 v_segment;
       void main() {
         float cover=max(u_viewport.x/960.0,u_viewport.y/540.0);
         float loose=1.0-clamp(u_arrival*1.5-a_point.x/960.0*0.5,0.0,1.0);
         vec2 p=(a_point-vec2(480.0,270.0))*cover+u_viewport*0.5+a_scatter*loose;
         float radius=0.425+u_aa;
         v_segment=vec2(1.0+a_corner.x*(1.0+radius),a_corner.y*radius);
         vec2 offset=u_clear>0.5
           ? a_direction*v_segment.x+vec2(-a_direction.y,a_direction.x)*v_segment.y
           : a_direction*2.0*a_corner.x;
         gl_Position=vec4((p+offset)/u_viewport*vec2(2.0,-2.0)+vec2(-1.0,1.0),0.0,1.0);
       }`,
      `precision mediump float; uniform float u_clear; uniform float u_aa; varying vec2 v_segment;
       void main() {
         float distance=length(v_segment-vec2(clamp(v_segment.x,0.0,2.0),0.0));
         float alpha=u_clear>0.5 ? 1.0-smoothstep(0.425,0.425+u_aa,distance) : 1.0;
         gl_FragColor=vec4(vec3(187.0,217.0,220.0)/255.0*mix(0.9,0.95,u_clear),alpha);
       }`,
    ]
    sources.forEach((source, index) => {
      const shader = gl.createShader(index ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)
      shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'Contour shader compilation failed')
      gl.attachShader(program, shader)
    })
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'Contour shader linking failed')
    for (const clear of [false, true]) {
      const buffer = gl.createBuffer(); buffers.push(buffer)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, contourGeometry(points, clear), gl.STATIC_DRAW)
    }
    locations = ['a_point', 'a_scatter', 'a_direction', 'a_corner'].map(name => gl.getAttribLocation(program, name))
    uniforms = Object.fromEntries(['u_viewport', 'u_arrival', 'u_clear', 'u_aa'].map(name => [name, gl.getUniformLocation(program, name)]))
    gl.clearColor(0, 0, 0, 0)
    canvas.dataset.renderer = 'webgl'
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      if (disposed) return
      fallbackReason = 'context-lost'; fallback(); lastArrival = -1; resize()
    }, { once: true })
  } catch (error) { fallbackReason = String(error?.message || error); fallback() }

  function resize() {
    if (disposed) return
    const bounds = stage.getBoundingClientRect()
    const nextWidth = Math.max(1, bounds.width), nextHeight = Math.max(1, bounds.height)
    const next = contourResolution(nextWidth, nextHeight, window.devicePixelRatio, mode)
    canvas.dataset.mode = mode
    if (canvas.width === next.width && canvas.height === next.height && width === nextWidth && height === nextHeight && lastArrival !== -1) return
    width = nextWidth; height = nextHeight; ratio = next.ratio
    if (canvas.width !== next.width) canvas.width = next.width
    if (canvas.height !== next.height) canvas.height = next.height
    cover = Math.max(width / 960, height / 540)
    if (gl) gl.viewport(0, 0, canvas.width, canvas.height)
    lastArrival = -1
    if (lastElapsed !== null) draw(lastElapsed)
  }
  const scheduleResize = () => {
    if (!resizeFrame && !disposed) resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize() })
  }
  const observer = new ResizeObserver(scheduleResize)
  observer.observe(stage)
  window.addEventListener('resize', scheduleResize)
  resize()
  function draw(elapsed) {
      if (disposed || (!gl && !context)) return
      lastElapsed = elapsed
      const arrival = contourArrival(elapsed)
      if (arrival === lastArrival) return
      lastArrival = arrival
      const started = performance.now()
      if (gl) {
        const clear = mode === 'clear'
        gl.clear(gl.COLOR_BUFFER_BIT); gl.useProgram(program)
        gl.bindBuffer(gl.ARRAY_BUFFER, buffers[clear ? 1 : 0])
        locations.forEach((location, index) => {
          gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 32, index * 8)
        })
        gl.uniform2f(uniforms.u_viewport, width, height)
        gl.uniform1f(uniforms.u_arrival, arrival)
        gl.uniform1f(uniforms.u_clear, clear ? 1 : 0)
        gl.uniform1f(uniforms.u_aa, .65 / ratio)
        gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.lineWidth(Math.max(1, ratio * .7))
        gl.drawArrays(clear ? gl.TRIANGLES : gl.LINES, 0, points.length * (clear ? 6 : 2))
      } else {
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.strokeStyle = mode === 'clear' ? '#b2ced1' : '#a8c3c6'
      context.lineWidth = mode === 'clear' ? .85 * ratio : Math.max(1, ratio * .7)
      context.lineCap = mode === 'clear' ? 'round' : 'butt'
      context.beginPath()
      for (const p of geometry) {
        const loose = 1 - Math.max(0, Math.min(1, arrival * 1.5 - p.x / 960 * .5))
        const x = (p.x - 480) * cover + width / 2 + p.dx * loose
        const y = (p.y - 270) * cover + height / 2 + p.dy * loose
        context.moveTo(x * ratio, y * ratio)
        context.lineTo((x + p.tx) * ratio, (y + p.ty) * ratio)
      }
      context.stroke()
      }
      submitMs += performance.now() - started; draws++
  }
  // Compile and exercise both geometries before playback; no readback, texture
  // upload, geometry allocation or blocking finish occurs on animation frames.
  draw(5200); mode = 'current'; lastArrival = -1; draw(5200); mode = 'clear'; resize()
  return {
    draw,
    setMode(next) {
      if (!['current', 'clear'].includes(next) || next === mode || disposed) return false
      mode = next; lastArrival = -1; resize(); return true
    },
    stats() { return { renderer: gl ? 'webgl' : 'canvas2d', mode, width: canvas.width, height: canvas.height,
      points: points.length, arrival: lastArrival, draws, fallbackReason, averageSubmitMs: draws ? submitMs / draws : 0 } },
    dispose() { disposed = true; observer.disconnect(); cancelAnimationFrame(resizeFrame); window.removeEventListener('resize', scheduleResize); release() },
  }
}
