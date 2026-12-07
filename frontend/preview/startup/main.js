import './preview.css'
import { t, locale, setLocale } from '../../src/i18n.js'
import logo from '../../public/logos/co-worker-mark-dark.svg?url'
import { createContours } from './contours.js'
import { OPENING_END, previewTiming, previewPhase } from './timeline.js'
import { createPortraitPlayback } from './portrait-playback.js'
import motionClip from './assets/portrait-seedance.mp4?url'

const $ = selector => document.querySelector(selector)
const stage = $('.preview-stage')
const film = $('.film')
const slider = $('.timeline')
const pauseButton = $('[data-action="pause"]')
const contours = createContours($('canvas'), stage)
// Read-only diagnostics for the isolated Electron preview check.
window.__CO_WORKER_CONTOUR_PREVIEW__ = Object.freeze({ stats: contours.stats })
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
const video = $('.portrait-video')
video.muted = true
if (!reduced) video.src = motionClip
const portrait = createPortraitPlayback(video, reduced)
const ambientLoops = film.getAnimations({ subtree: true })
let timing = previewTiming(18)
let animations = [], elapsed = 0, playing = false, frame = 0, origin = 0, lastUi = -Infinity
let currentPhase = ''
let resizeUiFrame = 0

document.querySelectorAll('[data-logo]').forEach(img => { img.src = logo })

// Contours use JS frames; the portrait uses native video decoding. Crossfades
// stay on compositor layers, and the portrait has no camera transform.
function animate(selector, property, stops) {
  document.querySelectorAll(selector).forEach(element => {
    const animation = element.animate(stops.map(([time, value, easing = 'linear']) => ({
      offset: time / timing.endAt, [property]: value, easing,
    })), { duration: timing.endAt, fill: 'both', easing: 'linear' })
    animation.pause()
    animation.currentTime = elapsed
    animations.push(animation)
  })
}

function buildFilm() {
  animations.filter(animation => !ambientLoops.includes(animation)).forEach(animation => animation.cancel())
  animations = []
  const end = timing.endAt
  animate('.film-intro', 'opacity', [[0, 1], [4180, 1], [4740, 0], [end, 0]])
  animate('.film-intro', 'transform', [[0, 'translateY(0)'], [4180, 'translateY(0)'], [4740, 'translateY(-10px)'], [end, 'translateY(-10px)']])
  animate('.film-ambient', 'opacity', [[0, 0], [900, 0], [3000, .3], [5100, .9], [6300, 1], [end, 1]])
  // Let detail emerge under the original particles, then release the warm
  // exposure slightly later. Only opacity changes; no full-video filters.
  const dissolve = 'cubic-bezier(.4, 0, .2, 1)'
  animate('.film-contours', 'opacity', [[0, 0], [4180, 0], [4740, 1], [7180, 1, dissolve], [8080, 0], [end, 0]])
  animate('.film-portrait', 'opacity', [[0, 0], [6800, 0, dissolve], [8180, 1], [end, 1]])
  animate('.portrait-tone', 'opacity', [[0, .66], [7180, .66, 'cubic-bezier(.45, 0, .35, 1)'], [8680, 0], [end, 0]])
  animate('.film-signature', 'opacity', [[0, 0], [5700, 0], [6600, 1], [end, 1]])
  animate('.film-orbit', 'opacity', [[0, 0], [2200, 0], [4000, .5], [5700, .6], [6600, 0], [end, 0]])
  animate('.film-orbit path', 'strokeDashoffset', [[0, '2600'], [2200, '2600'], [6900, '0'], [end, '0']])
  animate('.film-orbit circle', 'strokeDashoffset', [[0, '1480'], [2200, '1480'], [6900, '0'], [end, '0']])
  animate('.film-light', 'opacity', [[0, 0], [7600, 0], [10000, .65], [end, .65]])
  animate('.film-caption', 'opacity', [[0, 0], [7600, 0], [8250, 1], [end, 1]])
  animate('.film', 'opacity', [[0, 1], [timing.exitAt, 1], [end, 0]])
  // CSS ambient loops are also seekable and pause with the master timeline.
  ambientLoops.forEach(animation => { animation.pause(); animation.currentTime = elapsed })
  animations.push(...ambientLoops)
  slider.max = String(end)
  $('.time-total').textContent = formatTime(end)
}

function formatTime(ms) { return `00:${String(Math.floor(ms / 1000)).padStart(2, '0')}` }

function translate() {
  document.documentElement.lang = locale.value === 'zh' ? 'zh-CN' : 'en'
  document.title = `co-worker · ${t('startupPreview.title')}`
  document.querySelectorAll('[data-i18n]').forEach(element => { element.textContent = t(element.dataset.i18n) })
  document.querySelectorAll('[data-label]').forEach(element => { element.setAttribute('aria-label', t(element.dataset.label)) })
  stage.setAttribute('aria-label', t('startupPreview.title'))
  $('.preview-controls').setAttribute('aria-label', t('startupPreview.controls'))
  $('[data-action="locale"]').textContent = locale.value === 'zh' ? 'EN' : '中文'
  currentPhase = ''
  updateUi()
}

function updateUi() {
  const phase = previewPhase(elapsed, timing)
  slider.value = String(Math.round(elapsed))
  $('.time-current').textContent = formatTime(elapsed)
  pauseButton.textContent = t(`startupPreview.${playing ? 'pause' : 'play'}`)
  pauseButton.setAttribute('aria-pressed', String(!playing))
  if (phase !== currentPhase) {
    currentPhase = phase
    film.dataset.phase = phase
    $('.phase-label').textContent = t(`startupPreview.phase.${phase}`)
    $('.film-caption p').textContent = t(`startupPreview.${elapsed >= timing.readyAt ? 'ready' : 'preparing'}`)
  }
  stage.dataset.complete = String(phase === 'workspace')
  stage.dataset.playing = String(playing)
  document.querySelector('.workspace-preview').setAttribute('aria-hidden', String(phase !== 'workspace'))
  const clarity = contours.stats()
  $('.clarity-resolution').textContent = `${clarity.width} × ${clarity.height}`
  stage.dataset.contourRenderer = clarity.renderer
  stage.dataset.clarity = clarity.mode
}

function tick(now) {
  if (!playing) return
  elapsed = Math.min(timing.endAt, Math.max(elapsed, now - origin))
  if (elapsed >= 4180 && elapsed <= 8080) contours.draw(elapsed)
  portrait.sync(elapsed, true, timing.exitAt)
  if (now - lastUi >= 100 || elapsed === timing.endAt) { updateUi(); lastUi = now }
  if (elapsed === timing.endAt) { pause(); return }
  frame = requestAnimationFrame(tick)
}

function pause() {
  if (playing) elapsed = Math.min(timing.endAt, Math.max(0, performance.now() - origin))
  playing = false
  cancelAnimationFrame(frame)
  animations.forEach(animation => { animation.pause(); animation.currentTime = elapsed })
  portrait.sync(elapsed, false, timing.exitAt)
  updateUi()
}

function play() {
  if (elapsed >= timing.endAt) elapsed = 0
  playing = true
  origin = performance.now() - elapsed
  const documentNow = document.timeline.currentTime ?? performance.now()
  animations.forEach(animation => { animation.play(); animation.startTime = documentNow - elapsed })
  portrait.sync(elapsed, true, timing.exitAt)
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(tick)
  updateUi()
}

function seek(time, resume = playing) {
  pause()
  elapsed = Math.max(0, Math.min(timing.endAt, time))
  animations.forEach(animation => { animation.currentTime = elapsed })
  portrait.sync(elapsed, false, timing.exitAt, true)
  if (elapsed >= 4180 && elapsed <= 8080) contours.draw(elapsed)
  updateUi()
  if (resume && elapsed < timing.endAt) play()
}

document.querySelectorAll('[data-duration]').forEach(button => button.addEventListener('click', () => {
  pause()
  timing = previewTiming(Number(button.dataset.duration))
  elapsed = 0
  document.querySelectorAll('[data-duration]').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
  buildFilm()
  play()
}))
document.querySelectorAll('[data-action="replay"]').forEach(button => button.addEventListener('click', () => seek(0, true)))
$('[data-action="particles"]').addEventListener('click', () => seek(6600, false))
document.querySelectorAll('[data-clarity]').forEach(button => button.addEventListener('click', () => {
  if (!contours.setMode(button.dataset.clarity)) return
  document.querySelectorAll('[data-clarity]').forEach(item => item.setAttribute('aria-pressed', String(item === button)))
  contours.draw(elapsed)
  updateUi()
}))
const resizeUi = () => {
  if (!resizeUiFrame) resizeUiFrame = requestAnimationFrame(() => { resizeUiFrame = 0; updateUi() })
}
window.addEventListener('resize', resizeUi)
$('[data-action="extension"]').addEventListener('click', () => seek(OPENING_END, true))
pauseButton.addEventListener('click', () => playing ? pause() : play())
slider.addEventListener('input', () => seek(Number(slider.value), playing))
$('[data-action="locale"]').addEventListener('click', () => { setLocale(locale.value === 'zh' ? 'en' : 'zh'); translate() })
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { pause(); return }
  if (event.code === 'Space' && !event.target.closest('button, input')) {
    event.preventDefault()
    playing ? pause() : play()
  }
})
document.addEventListener('visibilitychange', () => { if (document.hidden) pause() })
window.addEventListener('pagehide', () => { pause(); cancelAnimationFrame(resizeUiFrame); window.removeEventListener('resize', resizeUi); animations.forEach(animation => animation.cancel()); contours.dispose(); portrait.dispose() }, { once: true })

// This isolated preview has its own temporary Electron profile.
setLocale('zh')
buildFilm()
translate()
// Decode stills before starting so the preview itself has no first-frame flash.
await Promise.all([portrait.ready.then(available => { film.dataset.motion = available ? 'video' : 'poster' }), ...['startup-neutral', 'startup-ambient', 'startup-scene'].map(async name => {
  const image = new Image()
  image.src = new URL(`../../public/startup/${name}.webp`, import.meta.url).href
  try { await image.decode() } catch { /* CSS assets remain available */ }
})])
play()
