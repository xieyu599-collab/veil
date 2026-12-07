import { flushPromises } from '@vue/test-utils'

export async function chooseSelect(trigger, value) {
  await trigger.trigger('click')
  await flushPromises()
  const option = [...document.querySelectorAll('.quiet-select-menu [role="option"]')]
    .find(element => element.dataset.value === String(value))
  if (!option) throw new Error(`Option not found: ${value}`)
  option.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}
