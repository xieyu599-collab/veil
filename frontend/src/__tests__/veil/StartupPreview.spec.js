import { describe, it, expect } from 'vitest'
import { OPENING_END, EXIT_MS, previewTiming, previewPhase } from '../../../preview/startup/timeline.js'
import { PORTRAIT_START, portraitState, createPortraitPlayback } from '../../../preview/startup/portrait-playback.js'
import { vi } from 'vitest'

describe('isolated startup preview timing', () => {
  it.each([12, 18, 30])('waits for simulated readiness at %s seconds, then crossfades', seconds => {
    const timing = previewTiming(seconds)
    expect(timing.readyAt).toBe(seconds * 1000)
    expect(previewPhase(timing.readyAt - 1, timing)).not.toBe('workspace')
    expect(previewPhase(timing.readyAt, timing)).toBe('ready')
    expect(previewPhase(timing.exitAt - 1, timing)).toBe('ready')
    expect(previewPhase(timing.exitAt, timing)).toBe('enter')
    expect(previewPhase(timing.endAt - 1, timing)).toBe('enter')
    expect(previewPhase(timing.endAt, timing)).toBe('workspace')
    expect(timing.endAt - timing.exitAt).toBe(EXIT_MS)
  })

  it('keeps the original contour and portrait sequence before new scenes', () => {
    const timing = previewTiming(18)
    expect(previewPhase(0, timing)).toBe('intro')
    expect(previewPhase(4180, timing)).toBe('particles')
    expect(previewPhase(7430, timing)).toBe('portrait')
    expect(previewPhase(OPENING_END, timing)).toBe('extension')
    expect(previewPhase(16700, timing)).toBe('extension')
  })

  it('resolves phases directly when seeking backwards or across a long wait', () => {
    const timing = previewTiming(30)
    expect(previewPhase(29000, timing)).toBe('extension')
    expect(previewPhase(11000, timing)).toBe('extension')
    expect(previewPhase(5200, timing)).toBe('particles')
    expect(previewPhase(0, timing)).toBe('intro')
  })

  it('falls back to the default for unsupported scenarios', () => {
    for (const value of [undefined, 0, -1, NaN, 60, '12']) {
      expect(previewTiming(value)).toEqual(previewTiming(18))
    }
  })
})

describe('portrait video synchronization', () => {
  it('only plays in the visible portrait interval and wraps the native loop', () => {
    expect(portraitState(PORTRAIT_START - 1, 30000, 12, true)).toEqual({ active: false, position: 0, playing: false })
    expect(portraitState(PORTRAIT_START + 13250, 30000, 12, true)).toEqual({ active: true, position: 1.25, playing: true })
    expect(portraitState(30000, 30000, 12, true).playing).toBe(false)
    expect(portraitState(10000, 30000, NaN, true).playing).toBe(false)
    expect(portraitState(10000, 30000, 12, true, true).playing).toBe(false)
  })

  it('pauses and seeks without re-seeking every animation frame', async () => {
    const video = new EventTarget()
    let position = 0
    const assignments = []
    Object.defineProperty(video, 'currentTime', { get: () => position, set: value => { position = value; assignments.push(value) } })
    Object.assign(video, { duration: 12, readyState: 2, play: vi.fn(() => Promise.resolve()), pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn() })
    const playback = createPortraitPlayback(video)
    expect(await playback.ready).toBe(true)
    playback.sync(8000, true, 20000)
    playback.sync(8050, true, 20000)
    playback.sync(8100, true, 20000)
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(assignments).toEqual([.82])
    playback.sync(8100, false, 20000)
    expect(video.pause).toHaveBeenCalledOnce()
    playback.sync(10000, false, 20000, true)
    expect(video.currentTime).toBe(2.82)
    playback.sync(0, false, 20000, true)
    expect(video.currentTime).toBe(0)
    playback.dispose()
    playback.sync(9000, true, 20000)
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
  })

  it('uses the still fallback for reduced motion and failed video decoding', async () => {
    const video = new EventTarget()
    video.play = vi.fn()
    const reduced = createPortraitPlayback(video, true)
    expect(await reduced.ready).toBe(false)
    reduced.sync(9000, true, 20000)
    expect(video.play).not.toHaveBeenCalled()
    const failed = createPortraitPlayback(video)
    video.dispatchEvent(new Event('error'))
    expect(await failed.ready).toBe(false)
    failed.sync(9000, true, 20000)
    expect(video.play).not.toHaveBeenCalled()
  })
})
