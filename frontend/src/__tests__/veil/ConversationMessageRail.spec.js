import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ConversationMessageRail from '../../components/ConversationMessageRail.vue'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function setup() {
  vi.stubGlobal('requestAnimationFrame', callback => setTimeout(callback, 0))
  vi.stubGlobal('cancelAnimationFrame', id => clearTimeout(id))
  const scroller = document.createElement('div')
  Object.defineProperty(scroller, 'clientHeight', { value: 400 })
  scroller.getBoundingClientRect = () => ({ top: 100 })
  scroller.scrollTo = vi.fn(({ top }) => { scroller.scrollTop = top })
  const positions = [120, 620, 1120]
  const items = positions.map((position, index) => {
    const row = document.createElement('article')
    row.dataset.messageId = `m${index}`
    row.getBoundingClientRect = () => ({ top: position - scroller.scrollTop })
    scroller.append(row)
    return { id: `m${index}`, label: `Message ${index}`, status: 'completed' }
  })
  const wrapper = mount(ConversationMessageRail, { props: { items, scroller } })
  return { wrapper, scroller, items }
}

describe('message position rail', () => {
  it('renders labeled ticks and jumps within its own scroller', async () => {
    const { wrapper, scroller } = setup()
    await wrapper.findAll('button')[1].trigger('click')
    await flushPromises()
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'instant' })
    expect(wrapper.findAll('button')[1].attributes('aria-current')).toBe('true')
    expect(wrapper.findAll('button')[1].attributes('title')).toBe('Message 1')
    wrapper.unmount()
  })

  it('updates the highlighted tick after manual scrolling', async () => {
    const { wrapper, scroller } = setup()
    scroller.scrollTop = 1000
    scroller.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => setTimeout(resolve, 10))
    await flushPromises()
    expect(wrapper.findAll('button')[2].attributes('aria-current')).toBe('true')
    wrapper.unmount()
  })

  it('uses a logarithmic number of row measurements while scrolling long histories', async () => {
    vi.stubGlobal('requestAnimationFrame', callback => setTimeout(callback, 0))
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'clientHeight', { value: 400 })
    Object.defineProperty(scroller, 'scrollHeight', { value: 12000 })
    scroller.getBoundingClientRect = () => ({ top: 100 })
    const items = Array.from({ length: 1000 }, (_, index) => {
      const row = document.createElement('article')
      row.dataset.messageId = `m${index}`
      row.getBoundingClientRect = vi.fn(() => ({ top: index * 12 - scroller.scrollTop }))
      scroller.append(row)
      return { id: `m${index}`, label: `Message ${index}` }
    })
    const wrapper = mount(ConversationMessageRail, { props: { items, scroller } })
    await flushPromises()
    const rows = [...scroller.querySelectorAll('[data-message-id]')]
    rows.forEach(row => row.getBoundingClientRect.mockClear())

    scroller.scrollTop = 5000
    scroller.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => setTimeout(resolve, 10))

    const measurements = rows.reduce((count, row) => count + row.getBoundingClientRect.mock.calls.length, 0)
    expect(measurements).toBeLessThanOrEqual(11)
    expect(wrapper.findAll('button')[Math.floor((5000 + 136) / 12)].attributes('aria-current')).toBe('true')
    wrapper.unmount()
  })

  it('expands a folded topic before locating its message', async () => {
    const { wrapper } = setup()
    const navigate = vi.fn()
    await wrapper.setProps({ navigate })
    await wrapper.findAll('button')[0].trigger('click')
    expect(navigate).toHaveBeenCalledWith('m0')
    wrapper.unmount()
  })

  it('removes listeners and hides the rail for an empty chat', async () => {
    const { wrapper, scroller } = setup()
    const remove = vi.spyOn(scroller, 'removeEventListener')
    await wrapper.setProps({ items: [] })
    expect(wrapper.find('nav').exists()).toBe(false)
    wrapper.unmount()
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function))
  })
})
