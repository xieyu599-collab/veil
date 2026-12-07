import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import SentMessageImage from '../../components/SentMessageImage.vue'
import { setLocale } from '../../i18n.js'

beforeEach(() => setLocale('en'))

describe('sent image preview', () => {
  it('keeps one stable button while loading and exposes the filename accessibly', async () => {
    const wrapper = mount(SentMessageImage, { props: { name: 'diagram.png' } })
    const button = wrapper.element
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.attributes('title')).toContain('diagram.png')
    expect(wrapper.attributes('aria-label')).toBe('Preview diagram.png')
    expect(wrapper.text()).toBe('Loading preview')
    await wrapper.setProps({ src: 'data:image/png;base64,AQID' })
    expect(wrapper.get('img').attributes()).toMatchObject({ alt: 'diagram.png', loading: 'lazy', decoding: 'async' })
    await wrapper.get('img').trigger('load')
    expect(wrapper.element).toBe(button)
    expect(wrapper.attributes('data-preview-state')).toBe('ready')
    expect(wrapper.attributes('aria-busy')).toBe('false')
    expect(wrapper.find('.sent-image-placeholder').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
    await wrapper.trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows a filename on preview failure and still opens the original', async () => {
    const wrapper = mount(SentMessageImage, { props: { name: 'unavailable.png', state: 'error' } })
    expect(wrapper.attributes('data-preview-state')).toBe('error')
    expect(wrapper.text()).toContain('unavailable.png')
    expect(wrapper.text()).toContain('Open original')
    expect(wrapper.attributes('aria-busy')).toBe('false')
    await wrapper.trigger('click')
    expect(wrapper.emitted('preview')).toHaveLength(1)
    wrapper.unmount()
  })

  it('handles invalid image data and resets only when the source changes', async () => {
    const wrapper = mount(SentMessageImage, { props: { name: 'broken.png', src: 'data:broken' } })
    await wrapper.get('img').trigger('error')
    expect(wrapper.attributes('data-preview-state')).toBe('error')
    expect(wrapper.find('img').exists()).toBe(false)
    await wrapper.setProps({ state: 'ready' })
    expect(wrapper.attributes('data-preview-state')).toBe('error')
    await wrapper.setProps({ src: 'data:replacement' })
    expect(wrapper.attributes('data-preview-state')).toBe('loading')
    await wrapper.get('img').trigger('load')
    expect(wrapper.attributes('data-preview-state')).toBe('ready')
    wrapper.unmount()
  })

  it('uses the existing Chinese locale for loading and failure', async () => {
    setLocale('zh')
    const wrapper = mount(SentMessageImage, { props: { name: '截图.png' } })
    expect(wrapper.text()).toBe('正在加载预览')
    expect(wrapper.attributes('aria-label')).toBe('预览 截图.png')
    await wrapper.setProps({ state: 'error' })
    expect(wrapper.text()).toContain('点击查看原图')
    wrapper.unmount()
  })
})
