import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import HandoffCards from '../../components/HandoffCards.vue'
import { setLocale, t } from '../../i18n.js'

it('inserts only selected entries into the draft and dismisses with Escape', async () => {
  setLocale('en')
  const workspace = {
    listHandoffs: vi.fn(async () => [{
      groupId: 'origin', title: 'Arm', revision: 2,
      entries: [
        { kind: 'decision', text: 'ESP32', sourceId: '' },
        { kind: 'verified', text: 'Private result', sourceId: '' },
      ],
    }]),
  }
  const wrapper = mount(HandoffCards, { props: {
    workspace, group: { id: 'destination', name: 'Destination' }, messages: [],
  } })
  const panel = wrapper.get('details')
  panel.element.open = true
  await panel.trigger('toggle')
  await flushPromises()
  await wrapper.get('select').setValue('origin')
  const checks = wrapper.findAll('input[type=checkbox]')
  await checks[1].setValue(false)
  await wrapper.get('button').trigger('click')
  const text = wrapper.emitted('insert')[0][0]
  expect(text).toContain('ESP32')
  expect(text).not.toContain('Private result')
  expect(panel.element.open).toBe(false)
  panel.element.open = true
  await panel.trigger('keydown', { key: 'Escape' })
  expect(panel.element.open).toBe(false)
  expect(wrapper.text()).toContain(t('handoff.label'))
  wrapper.unmount()
})
