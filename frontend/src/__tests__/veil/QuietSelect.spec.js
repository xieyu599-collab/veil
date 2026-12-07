import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QuietSelect from '../../components/QuietSelect.vue'

let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })
const options = [{ value: 'one', label: 'First question', description: 'Review the project' },
  { value: 'disabled', label: 'Unavailable', disabled: true }, { value: 'three', label: 'Third question' }]
function setup(props = {}) {
  wrapper = mount(QuietSelect, { attachTo: document.body, props: { modelValue: 'one', options, label: 'Questions', ...props } })
  return wrapper
}
const list = () => document.querySelector('[role="listbox"]')
async function key(value) { list().dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })); await flushPromises() }

describe('QuietSelect', () => {
  it('makes the menu visible before focusing it in Chromium', async () => {
    const nativeFocus = HTMLElement.prototype.focus
    const visibility = []
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (...args) {
      if (this.getAttribute('role') === 'listbox') visibility.push(this.style.visibility)
      return nativeFocus.apply(this, args)
    })
    setup()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(visibility).toEqual([''])
    expect(document.activeElement).toBe(list())
  })

  it('mounts a themed list only on demand and supports keyboard selection while skipping disabled options', async () => {
    setup()
    expect(wrapper.find('select').exists()).toBe(false)
    expect(list()).toBeNull()
    await wrapper.get('button').trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(list().getAttribute('aria-label')).toBe('Questions')
    expect(document.activeElement).toBe(list())
    expect(list().querySelectorAll('[role="option"]')).toHaveLength(3)
    await key('ArrowDown')
    expect(list().querySelector('.is-active').dataset.value).toBe('three')
    await key('Enter')
    expect(wrapper.emitted('update:modelValue')).toEqual([['three']])
    expect(wrapper.emitted('change')).toEqual([['three']])
    expect(list()).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('button').element)
  })

  it('dismisses with Escape, outside click, parent scroll, and browser back without changing the value', async () => {
    setup()
    for (const dismiss of [
      () => key('Escape'),
      () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      () => window.dispatchEvent(new Event('scroll')),
      () => window.dispatchEvent(new PopStateEvent('popstate')),
    ]) {
      await wrapper.get('button').trigger('click')
      await flushPromises()
      expect(list()).not.toBeNull()
      await dismiss()
      await flushPromises()
      expect(list()).toBeNull()
    }
    expect(wrapper.emitted('change')).toBeUndefined()
  })

  it('prevents disabled choices and closes if the control becomes unavailable', async () => {
    setup()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    list().querySelector('[data-value="disabled"]').click()
    expect(wrapper.emitted('change')).toBeUndefined()
    await wrapper.setProps({ disabled: true })
    expect(list()).toBeNull()
    await wrapper.get('button').trigger('click')
    expect(list()).toBeNull()
  })

  it('searches by typing, supports Home/End, and removes positioning observers on dismissal', async () => {
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() { disconnect() } })
    setup()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    await key('End')
    expect(list().querySelector('.is-active').dataset.value).toBe('three')
    await key('Home')
    await key('T')
    expect(list().querySelector('.is-active').dataset.value).toBe('three')
    await key('Escape')
    expect(disconnect).toHaveBeenCalled()
  })
})
