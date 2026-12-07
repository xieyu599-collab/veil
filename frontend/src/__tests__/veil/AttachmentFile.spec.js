import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import AttachmentFile from '../../components/AttachmentFile.vue'
import { setLocale } from '../../i18n.js'
const attachment = { id: 'doc-1', name: 'notes.md', mimeType: 'text/markdown', size: 48 }
beforeEach(() => {
  setLocale('en')
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })
it('opens a lazy plain-text preview, reports truncation and opens only the attachment ID', async () => {
  const api = { inspect: vi.fn(async () => ({ status: 'ready', text: '<img src=x onerror=alert(1)>', truncated: true })), open: vi.fn(async () => true) }
  const wrapper = mount(AttachmentFile, { props: { attachment, api }, attachTo: document.body })
  expect(api.inspect).not.toHaveBeenCalled()
  await wrapper.get('button').trigger('click'); await flushPromises()
  const dialog = document.querySelector('dialog')
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('pre').textContent).toBe('<img src=x onerror=alert(1)>')
  expect(dialog.querySelector('img')).toBeNull()
  expect(dialog.textContent).toContain('Partial text extracted')
  dialog.querySelector('footer button').click(); await flushPromises()
  expect(api.open).toHaveBeenCalledWith('doc-1')
  dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await flushPromises()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(wrapper.get('button').element)
  wrapper.unmount()
})
it('closes immediately during parsing and ignores late results when reopened', async () => {
  let finish
  const api = { inspect: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ status: 'empty', text: '' }) }
  const wrapper = mount(AttachmentFile, { props: { attachment, api }, attachTo: document.body })
  await wrapper.get('button').trigger('click'); await flushPromises()
  const dialog = document.querySelector('dialog')
  expect(dialog.textContent).toContain('Extracting')
  dialog.querySelector('header button').click(); await flushPromises()
  expect(dialog.open).toBe(false)
  await wrapper.get('button').trigger('click'); await flushPromises()
  finish({ status: 'ready', text: 'stale text' }); await flushPromises()
  expect(dialog.textContent).toContain('No text found')
  expect(dialog.textContent).not.toContain('stale text')
  wrapper.unmount()
})
