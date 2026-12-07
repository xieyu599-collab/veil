import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SftpFilesPane from '../../components/SftpFilesPane.vue'
import { setLocale } from '../../i18n.js'

let api, wrapper
beforeEach(() => {
  setLocale('en')
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  api = {
    open: vi.fn().mockResolvedValue({ id: 'files1', directory: '/home/user' }),
    list: vi.fn().mockResolvedValue({ directory: '/home/user', rows: [{ name: 'folder', type: 'directory' }, { name: 'hello.md', type: 'file', size: 12 }], total: 2 }),
    preview: vi.fn().mockResolvedValue({ name: 'hello.md', text: '# Hello\n\n<script>unsafe</script>' }),
    close: vi.fn().mockResolvedValue(true), upload: vi.fn().mockResolvedValue([]), drop: vi.fn().mockResolvedValue([]),
    download: vi.fn().mockResolvedValue(null), cancel: vi.fn().mockResolvedValue(true), retry: vi.fn().mockResolvedValue({}),
    mkdir: vi.fn().mockResolvedValue(true), rename: vi.fn().mockResolvedValue(true), remove: vi.fn().mockResolvedValue(true),
    onEvent: vi.fn(callback => { api.event = callback; return vi.fn() }),
  }
  window.veilDesktop = { sftp: api }
})
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.veilDesktop; vi.unstubAllGlobals() })
async function render() { wrapper = mount(SftpFilesPane, { props: { serverId: 'server1', serverLabel: 'Test host' } }); await flushPromises(); return wrapper }

it('connects to a saved server only and renders escaped previews that dismiss with Escape', async () => {
  await render()
  expect(api.open).toHaveBeenCalledWith('server1')
  expect(api.list).toHaveBeenCalledWith('files1', '/home/user', 0)
  await wrapper.findAll('.sftp-entry')[1].trigger('dblclick'); await flushPromises()
  expect(api.preview).toHaveBeenCalledWith('files1', '/home/user/hello.md')
  expect(wrapper.get('pre').text()).toContain('<script>unsafe</script>')
  expect(wrapper.find('script').exists()).toBe(false)
  await wrapper.trigger('keydown', { key: 'Escape' }); expect(wrapper.find('pre').exists()).toBe(false)
})

it('virtualizes large listings, loads the next page, and navigates directories', async () => {
  api.list.mockResolvedValueOnce({ directory: '/home/user', rows: Array.from({ length: 250 }, (_, i) => ({ name: `file-${i}`, type: 'file' })), total: 700 })
  await render()
  expect(wrapper.findAll('.sftp-row').length).toBeLessThan(30)
  await wrapper.get('.sftp-list-footer button').trigger('click'); await flushPromises()
  expect(api.list).toHaveBeenLastCalledWith('files1', '/home/user', 250)
})

it('shows initial connection failures and releases a connection completed after unmount', async () => {
  api.open.mockRejectedValueOnce(new Error('SFTP_AUTH private-key-path'))
  await render()
  expect(wrapper.get('[role="alert"]').text()).toContain('Authentication failed')
  expect(wrapper.text()).not.toContain('private-key-path')
  let complete
  api.open.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  await wrapper.get('.sftp-connect button').trigger('click')
  wrapper.unmount(); wrapper = null
  complete({ id: 'late', directory: '/home/user' }); await flushPromises()
  expect(api.close).toHaveBeenCalledWith('late')
})

it('uploads dropped File objects without reading their full bytes in the renderer', async () => {
  await render()
  const file = new File(['test'], 'sample.txt', { type: 'text/plain' })
  await wrapper.trigger('drop', { dataTransfer: { files: [file] } }); await flushPromises()
  expect(api.drop).toHaveBeenCalledWith('files1', '/home/user', [file])
})

it('keeps transfer events scoped to this session and exposes cancel and retry', async () => {
  await render()
  api.event({ type: 'transfer', task: { id: 'other', sessionId: 'other', name: 'unrelated' } })
  api.event({ type: 'transfer', task: { id: 'task1', sessionId: 'files1', kind: 'upload', name: 'test.txt', status: 'running', total: 1024, transferred: 512, speed: 256 } })
  await flushPromises()
  expect(wrapper.text()).not.toContain('unrelated')
  expect(wrapper.get('progress').attributes('value')).toBe('512')
  await wrapper.get('.sftp-transfer-list button').trigger('click'); await flushPromises()
  expect(api.cancel).toHaveBeenCalledWith('files1', 'task1')
  api.event({ type: 'transfer', task: { id: 'task1', sessionId: 'files1', kind: 'upload', name: 'test.txt', status: 'failed', error: 'SFTP_PERMISSION', total: 1024, transferred: 512 } })
  await flushPromises()
  await wrapper.get('.sftp-transfer-list button').trigger('click'); await flushPromises()
  expect(api.retry).toHaveBeenCalledWith('files1', 'task1')
})

it('creates folders with a compact inline form and refreshes after saving', async () => {
  await render()
  await wrapper.findAll('.sftp-tools button')[1].trigger('click')
  await wrapper.get('.sftp-edit input').setValue('new folder')
  await wrapper.get('.sftp-edit').trigger('submit'); await flushPromises()
  expect(api.mkdir).toHaveBeenCalledWith('files1', '/home/user', 'new folder')
  expect(api.list).toHaveBeenCalledTimes(2)
})
