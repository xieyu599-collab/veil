import { computed, defineComponent, h, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { useMessageRowWindow } from '../../composables/useMessageRowWindow.js'

let intersectionCallback

class TestIntersectionObserver {
  constructor(callback) { intersectionCallback = callback }
  observe() {}
  unobserve() {}
  disconnect() {}
}

function setup({ focused = false } = {}) {
  vi.stubGlobal('IntersectionObserver', TestIntersectionObserver)
  const messages = ref([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
  const enabled = ref(true)
  const wrapper = mount(defineComponent({
    setup() {
      const root = ref(null)
      const window = useMessageRowWindow({
        root,
        messages,
        enabled,
        estimateHeight: () => 80,
        initialCount: 1,
      })
      return () => h('div', { ref: root }, messages.value.map(message => h('article', {
        key: message.id,
        'data-message-id': message.id,
        'data-rendered': String(window.isRendered(message.id)),
      }, window.isRendered(message.id) ? [h('button', { tabindex: focused && message.id === 'c' ? 0 : -1 }, message.id)] : [])))
    },
  }), { attachTo: document.body })
  return { wrapper, messages, enabled }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('message row window', () => {
  it('keeps row elements and renders rows as they approach the viewport', async () => {
    const { wrapper } = setup()
    await flushPromises()
    expect(wrapper.findAll('[data-rendered="true"]').map(row => row.attributes('data-message-id'))).toEqual(['c'])

    intersectionCallback([
      { target: wrapper.find('[data-message-id="b"]').element, isIntersecting: true },
    ])
    await flushPromises()
    expect(wrapper.find('[data-message-id="b"]').attributes('data-rendered')).toBe('true')
    wrapper.unmount()
  })

  it('retains focused rows after they leave the observer range', async () => {
    const { wrapper } = setup({ focused: true })
    await flushPromises()
    const focusedRow = wrapper.find('[data-message-id="c"]').element
    focusedRow.querySelector('button').focus()
    intersectionCallback([{ target: focusedRow, isIntersecting: false }])
    await flushPromises()
    expect(wrapper.find('[data-message-id="c"]').attributes('data-rendered')).toBe('true')
    wrapper.unmount()
  })
})
