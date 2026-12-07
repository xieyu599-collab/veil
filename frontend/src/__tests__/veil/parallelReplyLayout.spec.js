import { mount } from '@vue/test-utils'
import { h, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { automaticReplySplits, boundedReplySplit, replySpacePriority } from '../../parallelReplyLayout.js'
import { useParallelReplyLayout } from '../../composables/useParallelReplyLayout.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function fixture() {
  const entries = ref([{ kind: 'codex', priority: 1 }, { kind: 'claude', priority: 1 }, { kind: 'hermes', priority: 1 }, { kind: 'deepseek-harness', priority: 1 }])
  const viewport = ref({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 1030, height: 616 }), contains: () => false })
  const enabled = ref(true)
  const contextKey = ref('first')
  let layout
  const wrapper = mount({ setup() { layout = useParallelReplyLayout({ entries, enabled, viewport, contextKey }); return () => h('div') } })
  return { wrapper, layout, entries, viewport, enabled, contextKey }
}

describe('reply space allocation', () => {
  it('keeps completed long answers large, while empty failures and queued models stay compact', () => {
    expect(replySpacePriority([{ role: 'agent', content: 'A useful answer', trace: { status: 'completed' } }])).toBe(3)
    expect(replySpacePriority([{ role: 'system', content: 'Stopped', trace: { status: 'stopped' } }])).toBe(1)
    expect(replySpacePriority([], { status: 'queued' })).toBe(1)
    expect(replySpacePriority([], { status: 'running' })).toBe(2)
    expect(automaticReplySplits([3, 3, 1, 1])).toEqual({ x: 0.5, y: 0.75 })
    expect(automaticReplySplits([1, 1, 3, 3])).toEqual({ x: 0.5, y: 0.25 })
    expect(automaticReplySplits([3, 1])).toEqual({ x: 0.75, y: 0.5 })
    expect(boundedReplySplit(1, 1030, 30, 240)).toBe(0.76)
    expect(boundedReplySplit(0, 180, 16, 104)).toBe(0.5)
  })

  it('defers automatic reflow during reading and leaves manual proportions alone', async () => {
    vi.useFakeTimers()
    const { wrapper, layout, entries } = fixture()
    layout.pauseReading()
    entries.value[0].priority = 3
    await nextTick()
    expect(layout.splits.value).toEqual({ x: 0.5, y: 0.5 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(layout.splits.value).toEqual({ x: 0.75, y: 0.75 })
    layout.emphasize('claude')
    const manual = { ...layout.splits.value }
    entries.value[2].priority = 3
    await nextTick()
    await vi.advanceTimersByTimeAsync(1600)
    expect(layout.splits.value).toEqual(manual)
    layout.reset()
    expect(layout.mode.value).toBe('auto')
    expect(layout.splits.value).toEqual({ x: 0.75, y: 0.5 })
    wrapper.unmount()
  })

  it('does not reflow a text selection and applies pending milestones after it is released', async () => {
    vi.useFakeTimers()
    const { wrapper, layout, entries, viewport } = fixture()
    const selection = { isCollapsed: false, anchorNode: document.body }
    vi.spyOn(window, 'getSelection').mockReturnValue(selection)
    viewport.value.contains = () => true
    entries.value[2].priority = 3
    await nextTick()
    await vi.advanceTimersByTimeAsync(1200)
    expect(layout.splits.value.y).toBe(0.5)
    selection.isCollapsed = true
    await vi.advanceTimersByTimeAsync(1200)
    expect(layout.splits.value.y).toBe(0.25)
    wrapper.unmount()
  })

  it('batches pointer movement into one frame, clamps sizes, and cancels dragging without losing the old layout', () => {
    const frames = []
    vi.stubGlobal('requestAnimationFrame', vi.fn(callback => { frames.push(callback); return frames.length }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const { wrapper, layout } = fixture()
    const target = { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() }
    layout.startDrag('x', { button: 0, pointerId: 7, currentTarget: target, preventDefault() {} })
    for (let i = 0; i < 50; i++) layout.moveDrag({ pointerId: 7, clientX: 10000, clientY: 0 })
    expect(frames).toHaveLength(1)
    frames[0]()
    expect(layout.splits.value.x).toBe(0.76)
    layout.cancelDrag()
    expect(layout.splits.value).toEqual({ x: 0.5, y: 0.5 })
    expect(layout.mode.value).toBe('auto')
    expect(target.releasePointerCapture).toHaveBeenCalledWith(7)
    layout.startDrag('y', { button: 0, pointerId: 9, currentTarget: target, preventDefault() {} })
    layout.moveDrag({ pointerId: 9, clientY: 450, clientX: 0 })
    layout.finishDrag({ pointerId: 9 })
    expect(layout.mode.value).toBe('manual')
    expect(layout.splits.value.y).toBeCloseTo((450 - 20 - 8) / 600)
    wrapper.unmount()
  })

  it('clears pending updates and drag capture when changing questions or unmounting', async () => {
    vi.useFakeTimers()
    const { wrapper, layout, entries, contextKey } = fixture()
    layout.emphasize('codex')
    contextKey.value = 'second'
    await nextTick()
    expect(layout.mode.value).toBe('auto')
    layout.pauseReading()
    entries.value[0].priority = 3
    await nextTick()
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
