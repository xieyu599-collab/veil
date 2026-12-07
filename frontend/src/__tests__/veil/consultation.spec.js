import { defineComponent, nextTick, onUpdated, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConsultationWindow from '../../components/ConsultationWindow.vue'
import { consultationRows } from '../../consultationModel.js'
import { useAgentTearOff } from '../../composables/useAgentTearOff.js'
import { useConsultationLauncher } from '../../composables/useConsultationLauncher.js'
import { setLocale } from '../../i18n.js'

let changed, runEvent
const state = () => ({ kind: 'codex', label: 'Codex', groupId: 'consult-1', context: '', canReference: true,
  imageSupport: { limit: 32, native: true }, attachmentTypes: ['image', 'file'], draftAttachments: [],
  sourceName: 'Main', pinned: false, snapshot: { agents: [{ kind: 'codex', installed: true, available: true }],
    groups: [{ id: 'consult-1', name: 'Codex', agentKinds: ['codex'], conversationType: 'direct', directAgentKind: 'codex', allowWrite: false }],
    messages: [], runs: [], runningGroupIds: [], humanGates: [] } })
function setup(value = state(), overrides = {}) {
  const api = { get: vi.fn(async () => value), ready: vi.fn(async () => true), send: vi.fn(async () => true), close: vi.fn(), pin: vi.fn(async value => value),
    attachments: { importAttachment: vi.fn(async () => imageRecord()), pickAttachments: vi.fn(async () => ({ attachments: [imageRecord()] })),
      preview: vi.fn(async id => ({ ...imageRecord(), id })), source: vi.fn(async () => ({ source: imageRecord().previewDataUrl })),
      discard: vi.fn(async ids => ({ discardedIds: ids })) },
    selectSession: vi.fn(async id => ({ ...value, groupId: id })), newSession: vi.fn(async () => value), reference: vi.fn(async () => true),
    stop: vi.fn(async () => true), openMain: vi.fn(), clearContext: vi.fn(),
    onChanged: vi.fn(callback => { changed = callback; return vi.fn() }),
    onRunEvent: vi.fn(callback => { runEvent = callback; return vi.fn() }), ...overrides }
  window.veilDesktop = { consultation: api }
  return { api, wrapper: mount(ConsultationWindow, { attachTo: document.body }) }
}
beforeEach(() => { localStorage.clear(); setLocale('en') })

const imageRecord = () => ({ id: 'clipboard-image', name: 'screenshot.png', mimeType: 'image/png', size: 3, previewDataUrl: 'data:image/png;base64,AQID' })
function clipboardImage() {
  const file = new File([Uint8Array.from([1, 2, 3])], 'screenshot.png', { type: 'image/png' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => Uint8Array.from([1, 2, 3]).buffer })
  return file
}
afterEach(() => { delete window.veilDesktop; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('consultation window', () => {
  it('hides stored memory metadata in questions and title hints without removing it from storage', async () => {
    const value = state(), question = '解释服务器405是什么意思'
    const original = question + '\n\n<veil-history-context>\nHistorical excerpts from user-authorized conversations.\n'
      + JSON.stringify([{messageId:'private-id',title:'Other chat',role:'user',text:'Previous question'}])
      + '\n</veil-history-context>'
    value.snapshot.messages.push({id:'with-memory',groupId:'consult-1',role:'user',content:original})
    const {wrapper}=setup(value); await flushPromises()
    expect(wrapper.get('.consultation-question').text()).toBe(question)
    expect(wrapper.get('.consultation-identity strong').attributes('title')).toBe(question)
    expect(wrapper.text()).not.toContain('private-id')
    expect(wrapper.text()).not.toContain('Historical excerpts')
    expect(wrapper.find('.history-citations').exists()).toBe(false)
    expect(value.snapshot.messages[0].content).toBe(original)
    wrapper.unmount()
  })
  it('exposes scoped model selection in a WorkBuddy popup', async () => {
    const value = workbuddyState(); value.groupId = 'wb-model-popup'
    value.snapshot.groups[0].id = value.groupId
    const get = vi.fn(async query => ({ ...query, supported: true, models: [{ id: 'native-a', name: 'Native A', efforts: [], modelSource: 'native' }], inherited: true }))
    const set = vi.fn(async query => ({ ...await get(query), ...query, inherited: false }))
    const { wrapper } = setup(value, { agentModels: { get, set } })
    await flushPromises(); await new Promise(requestAnimationFrame)
    await wrapper.get('.agent-model-trigger').trigger('click'); await flushPromises()
    expect(get).toHaveBeenCalledWith({ kind: 'workbuddy', groupId: value.groupId })
    await wrapper.get('.agent-model-select').trigger('click'); await flushPromises()
    document.querySelector('[role="option"][data-value="native-a"]').click(); await flushPromises()
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ kind: 'workbuddy', groupId: value.groupId, modelId: 'native-a' }))
    expect(wrapper.get('.agent-model-select').text()).toContain('Native A')
    wrapper.unmount()
  })
  function workbuddyState() {
    const value = state()
    value.kind = 'workbuddy'; value.label = 'WorkBuddy'; value.permissionMode = 'read-only'
    value.canSetPermission = true; value.workdir = 'E:\\Project'
    value.snapshot.agents = [{ kind: 'workbuddy', installed: true, available: true }]
    Object.assign(value.snapshot.groups[0], { directAgentKind: 'workbuddy', agentKinds: ['workbuddy'] })
    return value
  }
  it('switches WorkBuddy permissions after saving, preserves drafts and recovers from save failure', async () => {
    let finish
    const setPermission = vi.fn(() => new Promise(resolve => { finish = resolve }))
    const { wrapper } = setup(workbuddyState(), { setPermission })
    await flushPromises(); await new Promise(requestAnimationFrame)
    await wrapper.get('textarea').setValue('My unsent draft')
    await wrapper.get('.consultation-permission-select').trigger('click'); await flushPromises()
    expect(document.querySelector('[role="listbox"]').textContent).toContain('E:\\Project')
    document.querySelector('[role="option"][data-value="workspace-write"]').click(); await flushPromises()
    expect(setPermission).toHaveBeenCalledWith({ groupId: 'consult-1', mode: 'workspace-write' })
    expect(wrapper.get('.consultation-permission-select').element.disabled).toBe(true)
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    expect(wrapper.get('textarea').element.disabled).toBe(false)
    expect(wrapper.get('.consultation-permission-select').text()).toContain('Read only')
    finish({ groupId: 'consult-1', permissionMode: 'workspace-write' }); await flushPromises()
    expect(wrapper.get('.consultation-permission-select').text()).toContain('Workspace write')
    expect(wrapper.get('textarea').element.value).toBe('My unsent draft')
    setPermission.mockRejectedValueOnce(new Error('private error'))
    await wrapper.get('.consultation-permission-select').trigger('click'); await flushPromises()
    document.querySelector('[role="option"][data-value="read-only"]').click(); await flushPromises()
    expect(wrapper.get('.consultation-permission-error').text()).toContain('Permissions were not updated')
    expect(wrapper.get('.consultation-permission-select').text()).toContain('Workspace write')
    expect(wrapper.get('.consultation-permission-select').element.disabled).toBe(false)
    setPermission.mockResolvedValueOnce({ groupId: 'consult-1', permissionMode: 'read-only' })
    await wrapper.get('.consultation-permission-select').trigger('click'); await flushPromises()
    document.querySelector('[role="option"][data-value="read-only"]').click(); await flushPromises()
    expect(wrapper.find('.consultation-permission-error').exists()).toBe(false)
    expect(wrapper.get('.consultation-permission-select').text()).toContain('Read only')
    wrapper.unmount()
  })
  it('blocks permission switching during a run and preserves newer authoritative permission broadcasts', async () => {
    const value = workbuddyState(); let finish
    const { api, wrapper } = setup(value, { setPermission: vi.fn(() => new Promise(resolve => { finish = resolve })) })
    await flushPromises(); await new Promise(requestAnimationFrame)
    await wrapper.get('.consultation-permission-select').trigger('click'); await flushPromises()
    document.querySelector('[role="option"][data-value="workspace-write"]').click(); await flushPromises()
    const newer = structuredClone(value); newer.permissionMode = 'read-only'
    newer.snapshot.runningGroupIds = ['consult-1']; changed(newer); await flushPromises()
    finish({ groupId: 'consult-1', permissionMode: 'workspace-write' }); await flushPromises()
    expect(wrapper.get('.consultation-permission-select').text()).toContain('Read only')
    expect(wrapper.get('.consultation-permission-select').element.disabled).toBe(true)
    expect(api.setPermission).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('picks documents and sends a file-only turn using scoped attachment metadata', async () => {
    const { api, wrapper } = setup()
    await flushPromises()
    const document = { id: 'notes-file', name: 'notes.md', mimeType: 'text/markdown', size: 12 }
    api.attachments.pickAttachments.mockResolvedValueOnce({ attachments: [document] })
    await wrapper.get('.consultation-attach').trigger('click'); await flushPromises()
    expect(wrapper.get('.consultation-image-item.is-file').text()).toContain('notes.md')
    expect(wrapper.find('.consultation-image-item img').exists()).toBe(false)
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(false)
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(api.send).toHaveBeenCalledWith({ text: '', includeContext: false, attachments: [document] })
    expect(wrapper.find('.consultation-image-item').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows existing chat permissions, keeps drafts local and disables sending when its Agent is unavailable', async () => {
    const value = { ...state(), permissionMode: 'workspace-write', title: 'Existing conversation' }
    const { api, wrapper } = setup(value); await flushPromises()
    expect(wrapper.get('.consultation-composer-tools').text()).toContain('Workspace write')
    await wrapper.get('textarea').setValue('My popup draft')
    const unavailable = structuredClone(value)
    unavailable.snapshot.agents[0].available = false
    changed(unavailable); await nextTick()
    expect(wrapper.get('textarea').element.value).toBe('My popup draft')
    expect(wrapper.get('button[type="submit"]').element.disabled).toBe(true)
    expect(api.send).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('copies the final Markdown answer without separately displayed commentary', async () => {
    const value = state()
    value.snapshot.messages = [{ id: 'final-copy', groupId: 'consult-1', role: 'agent', agentKind: 'codex',
      content: 'Checking files.\n\n## Result\n\n**Done**',
      trace: { runId: 'copy-run', agentRunId: 'copy-agent', status: 'completed', events: [{ type: 'commentary', summary: 'Checking files.' }] } }]
    const { wrapper } = setup(value)
    const writeText = vi.fn(async () => true)
    Object.assign(window.veilDesktop, { isDesktop: true, clipboard: { writeText } })
    await flushPromises()
    await wrapper.get('.consultation-reply-actions button').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('## Result\n\n**Done**')
    wrapper.unmount()
  })

  it('acknowledges and deduplicates stopping from either reply feedback or the composer', async () => {
    const value = state()
    value.snapshot.runningGroupIds = ['consult-1']
    value.snapshot.runs = [{ runId: 'consult-run', groupId: 'consult-1', phase: 'running', mode: 'manual', targetKinds: ['codex'],
      agentRuns: [{ kind: 'codex', agentRunId: 'consult-attempt', status: 'running', output: 'A partial answer', events: [] }] }]
    let acceptStop
    const { api, wrapper } = setup(value, { stop: vi.fn(() => new Promise(resolve => { acceptStop = resolve })) })
    await flushPromises()
    await wrapper.get('.conversation-activity-stop').trigger('click')
    expect(api.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.conversation-activity').text()).toContain('Stopping…')
    expect(wrapper.get('.consultation-send.is-stop').attributes('disabled')).toBeDefined()
    expect(wrapper.get('textarea').element.disabled).toBe(false)
    acceptStop(true)
    await flushPromises()
    expect(wrapper.get('.conversation-activity-stop').attributes('disabled')).toBeDefined()
    value.snapshot.runs[0].agentRuns[0].status = 'stopped'
    value.snapshot.runningGroupIds = []
    changed(structuredClone(value))
    await flushPromises()
    expect(wrapper.find('.conversation-activity-stop').exists()).toBe(false)
    wrapper.unmount()
  })

  it('copies through the native API, waits for success and localizes failures', async () => {
    const value = state()
    value.snapshot.messages = [{ id: 'copy-answer', groupId: 'consult-1', role: 'agent', agentKind: 'codex', content: '中文\n  answer\t😀' }]
    const { wrapper } = setup(value)
    let finish
    const writeText = vi.fn(() => new Promise(resolve => { finish = resolve }))
    Object.assign(window.veilDesktop, { isDesktop: true, clipboard: { writeText } })
    await flushPromises()
    const button = wrapper.get('.consultation-reply-actions button')
    await button.trigger('click')
    expect(writeText).toHaveBeenCalledWith('中文\n  answer\t😀')
    expect(button.attributes('aria-label')).toBe('Copy message')
    finish(true); await flushPromises()
    expect(button.attributes('aria-label')).toBe('Copied')
    writeText.mockRejectedValueOnce(new Error('private platform error'))
    await button.trigger('click'); await flushPromises()
    expect(button.attributes('aria-label')).toBe('Copy message')
    expect(wrapper.get('.consultation-error').text()).toContain('The message could not be copied.')
    expect(wrapper.text()).not.toContain('private platform error')
    wrapper.unmount()
  })

  it('separates sent images from text and omits empty bubbles for image-only questions', async () => {
    const value = state()
    value.snapshot.messages = [
      { id: 'image-text', groupId: 'consult-1', role: 'user', content: 'Compare **both** screenshots.',
        attachments: [imageRecord(), { ...imageRecord(), id: 'other-image' }] },
      { id: 'image-only', groupId: 'consult-1', role: 'user', content: '', attachments: [imageRecord()] },
    ]
    const { wrapper } = setup(value)
    await flushPromises()
    const message = wrapper.get('[data-message-id="image-text"]')
    expect(message.get('.consultation-message-images').classes()).toContain('multiple-images')
    expect(message.findAll('.sent-message-image')).toHaveLength(2)
    expect(message.get('.consultation-question strong').text()).toBe('both')
    expect(message.find('.consultation-question img').exists()).toBe(false)
    expect(message.get('.consultation-message-images').element.compareDocumentPosition(message.get('.consultation-question').element)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.find('[data-message-id="image-only"] .consultation-question').exists()).toBe(false)
    const button = message.get('.sent-message-image')
    await button.get('img').trigger('load')
    expect(button.attributes('data-preview-state')).toBe('ready')
    expect(button.text()).toBe('')
    await button.trigger('click')
    await flushPromises()
    expect(document.querySelector('.attachment-media-preview-dialog img')?.getAttribute('alt')).toBe('screenshot.png')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.querySelector('.attachment-media-preview-dialog')).toBeNull()
    wrapper.unmount()
  })

  it('shows an unavailable preview after bounded retries rather than an empty image', async () => {
    const value = state(), record = { ...imageRecord() }
    delete record.previewDataUrl
    value.snapshot.messages = [{ id: 'unavailable', groupId: 'consult-1', role: 'user', content: '', attachments: [record] }]
    const { wrapper, api } = setup(value)
    api.attachments.preview.mockRejectedValue(new Error('unavailable'))
    await flushPromises()
    const button = wrapper.get('.consultation-message-images .sent-message-image')
    expect(api.attachments.preview).toHaveBeenCalledTimes(2)
    expect(button.attributes('data-preview-state')).toBe('error')
    expect(button.text()).toContain('screenshot.png')
    expect(button.text()).toContain('Open original')
    await button.trigger('click')
    await flushPromises()
    expect(api.attachments.source).toHaveBeenCalledWith(record.id)
    expect(document.querySelector('.attachment-media-preview-dialog')).not.toBeNull()
    wrapper.unmount()
  })

  it('renders Markdown in both live public stages and saved consultation answers', async () => {
    const markdown = '## Verified mapping\n\n**Authentication** uses `ticket`.\n\n| Item | Value | Source |\n|---|---|---|\n| H5 | `https://example.edu.cn:8081/attendance` | `INDEX.md:10` |'
    const value = state()
    value.snapshot.messages = [{ id: 'saved', groupId: 'consult-1', role: 'agent', agentKind: 'codex', content: markdown }]
    value.snapshot.runs = [{ runId: 'live', groupId: 'consult-1', targetKinds: ['codex'], phase: 'running',
      agentRuns: [{ agentRunId: 'attempt', kind: 'codex', status: 'running', output: 'A **formatted** answer.',
        events: [{ id: 'progress', seq: 1, type: 'commentary', summary: markdown }] }] }]
    value.snapshot.runningGroupIds = ['consult-1']
    const { wrapper } = setup(value)
    await flushPromises()
    const progress = wrapper.get('.workstream-narrative-content .markdown-body')
    expect(progress.get('h2').text()).toBe('Verified mapping')
    expect(progress.get('strong').text()).toBe('Authentication')
    expect(progress.findAll('th')).toHaveLength(3)
    expect(progress.get('tbody td code').text()).toContain('https://example.edu.cn:8081')
    expect(wrapper.get('[data-message-id="saved"] .message-answer h2').text()).toBe('Verified mapping')
    expect(wrapper.get('[data-message-id="saved"] .message-answer tbody').text()).toContain('INDEX.md:10')
    expect(wrapper.findAll('.message-answer strong').some(node => node.text() === 'formatted')).toBe(true)
    expect(wrapper.get('textarea').element.disabled).toBe(false)
    wrapper.unmount()
  })

  it('decodes unsupported thumbnail formats only on demand and stores a bounded small preview', async () => {
    const decode = vi.fn(async () => {})
    const decoded = { naturalWidth: 1600, naturalHeight: 800, decode, src: '' }
    vi.stubGlobal('Image', class { constructor() { return decoded } })
    const draw = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw })
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(imageRecord().previewDataUrl)
    const value = state()
    value.snapshot.messages.push({ id: 'gif-question', groupId: 'consult-1', role: 'user', content: '',
      attachments: [{ id: 'gif-image', name: 'animation.gif', mimeType: 'image/gif', size: 50 }] })
    const { api, wrapper } = setup(value)
    api.attachments.preview.mockResolvedValue({ id: 'gif-image', name: 'animation.gif', mimeType: 'image/gif', size: 50 })
    await flushPromises()
    expect(api.attachments.source).toHaveBeenCalledWith('gif-image')
    expect(decode).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledWith(decoded, 0, 0, 320, 160)
    expect(decoded.src).toBe('')
    expect(wrapper.get('.consultation-message-images img').attributes('src')).toBe(imageRecord().previewDataUrl)
    wrapper.unmount()
  })

  it('pastes image bytes into a removable thumbnail and supports image-only send', async () => {
    const { api, wrapper } = setup(); await flushPromises()
    await wrapper.get('textarea').trigger('paste', { clipboardData: { files: [clipboardImage()] } })
    await flushPromises()
    expect(api.attachments.importAttachment).toHaveBeenCalledWith('consult-1', {
      name: 'screenshot.png', mimeType: 'image/png', bytes: Uint8Array.from([1, 2, 3]),
    })
    expect(wrapper.get('.consultation-image-thumb img').attributes('src')).toBe(imageRecord().previewDataUrl)
    expect(wrapper.get('.consultation-send').attributes('disabled')).toBeUndefined()
    await wrapper.get('form').trigger('submit'); await flushPromises()
    const { previewDataUrl, ...reference } = imageRecord()
    expect(api.send).toHaveBeenCalledWith({ text: '', includeContext: false, attachments: [reference] })
    expect(wrapper.find('.consultation-image-strip').exists()).toBe(false)
    expect(api.attachments.discard).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('shows public stages and puts current feedback below streaming text while accepting the next draft', async () => {
    const value = state()
    value.snapshot.runs = [{ runId: 'run-1', groupId: 'consult-1', targetKinds: ['codex'], phase: 'running',
      agentRuns: [{ agentRunId: 'attempt', kind: 'codex', status: 'running', output: 'A partial explanation.',
        events: [{ seq: 1, type: 'commentary', summary: 'Check the configuration first.' },
          { id: 'search', seq: 2, type: 'tool_start', title: 'search', summary: 'rg config .', status: 'running' }] }] }]
    value.snapshot.runningGroupIds = ['consult-1']
    const enqueue = vi.fn(async () => true), { wrapper } = setup(value, { enqueue })
    await flushPromises()
    expect(wrapper.text()).toContain('Check the configuration first.')
    expect(wrapper.get('.worklog-headline').text()).toBe('Search workspace · 1')
    expect(wrapper.get('.consultation-message.agent .conversation-activity').text()).toBe('Searching the workspace')
    expect(wrapper.get('.message-answer').element.compareDocumentPosition(wrapper.get('.conversation-activity').element)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(wrapper.get('textarea').element.disabled).toBe(false)
    expect(wrapper.get('.consultation-attach').element.disabled).toBe(false)
    await wrapper.get('textarea').setValue('Also explain the port')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(enqueue).toHaveBeenCalledWith({ text: 'Also explain the port', includeContext: false, runId: 'run-1' })
    expect(wrapper.find('.is-stop').exists()).toBe(true)
    wrapper.unmount()
  })

  it('supports drag and picker imports and removes only explicitly discarded images', async () => {
    const { api, wrapper } = setup(); await flushPromises()
    await wrapper.get('form').trigger('dragenter', { dataTransfer: { files: [clipboardImage()] } })
    expect(wrapper.get('form').classes()).toContain('is-dragging')
    await wrapper.get('form').trigger('drop', { dataTransfer: { files: [clipboardImage()] } }); await flushPromises()
    expect(wrapper.findAll('.consultation-image-item')).toHaveLength(1)
    await wrapper.get('.consultation-image-remove').trigger('click'); await flushPromises()
    expect(api.attachments.discard).toHaveBeenCalledWith(['clipboard-image'])
    expect(wrapper.find('.consultation-image-item').exists()).toBe(false)
    await wrapper.get('.consultation-attach').trigger('click'); await flushPromises()
    expect(api.attachments.pickAttachments).toHaveBeenCalledWith('consult-1')
    expect(wrapper.findAll('.consultation-image-item')).toHaveLength(1)
    wrapper.unmount()
  })

  it('restores failed image sends with their text and previews without closing the consultation on Escape', async () => {
    const { api, wrapper } = setup(); await flushPromises()
    await wrapper.get('textarea').trigger('paste', { clipboardData: { files: [clipboardImage()] } }); await flushPromises()
    api.send.mockRejectedValueOnce(new Error('LOCAL_AGENT_UNAVAILABLE'))
    await wrapper.get('textarea').setValue('Explain the screenshot')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('Explain the screenshot')
    expect(wrapper.find('.consultation-image-thumb').exists()).toBe(true)
    await wrapper.get('.consultation-image-thumb').trigger('click'); await flushPromises()
    expect(document.querySelector('[role="dialog"] img').getAttribute('src')).toBe(imageRecord().previewDataUrl)
    expect(document.body.classList.contains('media-preview-open')).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flushPromises()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.body.classList.contains('media-preview-open')).toBe(false)
    expect(api.close).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('discards a late import after switching sessions instead of inserting it into the new draft', async () => {
    let finishImport
    const { api, wrapper } = setup(); await flushPromises()
    api.attachments.importAttachment.mockImplementationOnce(() => new Promise(resolve => { finishImport = resolve }))
    const file = clipboardImage()
    await wrapper.get('textarea').trigger('paste', { clipboardData: { files: [file] } }); await flushPromises()
    expect(wrapper.get('.consultation-image-note').text()).toBe('Importing attachments…')
    const next = state(); next.groupId = 'consult-2'; next.snapshot.groups.push({ ...next.snapshot.groups[0], id: 'consult-2' })
    changed(next); await flushPromises()
    finishImport(imageRecord()); await flushPromises()
    expect(wrapper.find('.consultation-image-item').exists()).toBe(false)
    expect(api.attachments.discard).toHaveBeenCalledWith(['clipboard-image'])
    wrapper.unmount()
  })

  it('loads saved image previews lazily and distinguishes file-based image delivery', async () => {
    const value = state(); value.kind = 'workbuddy'; value.imageSupport.native = false
    value.draftAttachments = [imageRecord()]
    const { previewDataUrl, ...reference } = imageRecord()
    value.snapshot.messages.push({ id: 'image-question', groupId: 'consult-1', role: 'user', content: '', attachments: [reference] })
    const { api, wrapper } = setup(value); await flushPromises()
    expect(api.attachments.preview).toHaveBeenCalledWith('clipboard-image')
    expect(wrapper.get('.consultation-message-images img').attributes('src')).toBe(imageRecord().previewDataUrl)
    expect(wrapper.get('.consultation-image-note').text()).toContain('Images are sent as files')
    expect(wrapper.find('.consultation-image-item').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps older running desktop processes usable while still reporting other ready failures', async () => {
    const frames = new Map(); let nextFrame = 0
    vi.stubGlobal('requestAnimationFrame', fn => { frames.set(++nextFrame, fn); return nextFrame })
    vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
    const old = setup(state(), { ready: vi.fn().mockRejectedValue(new Error("No handler registered for 'consultation:ready'")) })
    await flushPromises()
    let batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(16)); await flushPromises()
    expect(old.api.ready).toHaveBeenCalledOnce()
    expect(old.wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(old.wrapper.get('textarea').element.disabled).toBe(false)
    old.wrapper.unmount()
    const failed = setup(state(), { ready: vi.fn().mockRejectedValue(new Error('CONSULTATION_WINDOW_UNAVAILABLE')) })
    await flushPromises()
    batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(32)); await flushPromises()
    expect(failed.wrapper.get('[role="alert"]').text()).toContain('could not open')
    failed.wrapper.unmount()
  })

  it('acknowledges opening only after its conversation is usable, and never after unmount', async () => {
    const frames = new Map(); let nextFrame = 0
    vi.stubGlobal('requestAnimationFrame', fn => { frames.set(++nextFrame, fn); return nextFrame })
    vi.stubGlobal('cancelAnimationFrame', id => frames.delete(id))
    let finishGet
    const first = setup(state(), { get: vi.fn(() => new Promise(resolve => { finishGet = resolve })) })
    expect(first.wrapper.get('textarea').element.disabled).toBe(true)
    expect(first.api.ready).not.toHaveBeenCalled()
    finishGet(state()); await flushPromises()
    expect(first.wrapper.get('textarea').element.disabled).toBe(false)
    expect(first.api.ready).not.toHaveBeenCalled()
    const pendingFrames = [...frames.values()]; frames.clear(); pendingFrames.forEach(fn => fn(16))
    expect(first.api.ready).toHaveBeenCalledOnce()
    first.wrapper.unmount()
    const second = setup(state(), { get: vi.fn(() => new Promise(resolve => { finishGet = resolve })) })
    second.wrapper.unmount(); finishGet(state()); await flushPromises()
    const remaining = [...frames.values()]; frames.clear(); remaining.forEach(fn => fn(32))
    expect(second.api.ready).not.toHaveBeenCalled()
  })

  it('opens quietly, uses saved records and quotes only through an explicit action', async () => {
    const value = state()
    value.snapshot.messages.push({ id: 'answer', groupId: 'consult-1', role: 'agent', content: 'A second opinion', elapsedMs: 1000,
      trace: { runId: 'old-run', agentRunId: 'old-attempt', status: 'completed', events: [{ seq: 1, type: 'commentary', summary: 'Reading the source' }] } })
    const { api, wrapper } = setup(value)
    await flushPromises()
    expect(api.send).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('A second opinion')
    expect(wrapper.find('.response-process-details').exists()).toBe(false)
    expect(wrapper.text()).toContain('Reading the source')
    await wrapper.get('.consultation-reference').trigger('click')
    await flushPromises()
    expect(api.reference).toHaveBeenCalledWith('answer')
    expect(api.send).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('shows selected context for review, clears the sent draft immediately and keeps failed drafts', async () => {
    let reject
    const value = state(); value.context = 'Selected text'
    const { api, wrapper } = setup(value)
    await flushPromises()
    expect(wrapper.get('.consultation-context details').element.open).toBe(false)
    expect(wrapper.get('.consultation-context blockquote').text()).toBe('Selected text')
    api.send.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await wrapper.get('textarea').setValue('Explain this')
    await wrapper.get('form').trigger('submit')
    expect(api.send).toHaveBeenCalledWith({ text: 'Explain this', includeContext: true })
    expect(wrapper.get('textarea').element.value).toBe('')
    expect(wrapper.find('.is-stop').exists()).toBe(true)
    reject(new Error('LOCAL_AGENT_UNAVAILABLE')); await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('Explain this')
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy()
    wrapper.unmount()
  })

  it('streams deltas without replacing the process disclosure or forcing a reader to the bottom', async () => {
    const value = state()
    value.snapshot.messages.push({ id: 'question', groupId: 'consult-1', role: 'user', content: 'Help' })
    value.snapshot.runs = [{ runId: 'run-1', groupId: 'consult-1', threadRootId: 'question', targetKinds: ['codex'], phase: 'running',
      agentRuns: [{ agentRunId: 'attempt-1', kind: 'codex', round: 1, status: 'running', output: '', startedAt: Date.now(),
        events: [{ seq: 1, type: 'commentary', summary: 'Reading the interface' },
          { id: 'read', seq: 2, type: 'tool_result_summary', title: 'read_file', summary: 'src/main.js', status: 'completed' }] }] }]
    value.snapshot.runningGroupIds = ['consult-1']
    const { wrapper } = setup(value); await flushPromises()
    const details = wrapper.get('.execution-details')
    details.element.open = true; await details.trigger('toggle')
    await wrapper.get('.consultation-messages').trigger('wheel', { deltaY: -20 })
    for (let n = 0; n < 128; n++) runEvent({ runId: 'run-1', groupId: 'consult-1', threadRootId: 'question', agentRunId: 'attempt-1',
      agentKind: 'codex', round: 1, seq: n + 2, type: 'answer_delta', delta: `token${n} ` })
    await nextTick()
    expect(wrapper.get('.message-answer').text()).toContain('token127')
    expect(wrapper.get('.execution-details').element).toBe(details.element)
    expect(details.element.open).toBe(true)
    expect(wrapper.find('.consultation-latest').exists()).toBe(true)
    wrapper.unmount()
  })

  it('preserves per-session drafts, avoids sending during IME composition and closes with Escape', async () => {
    const value = state(), next = { ...value, groupId: 'consult-2', snapshot: { ...value.snapshot,
      groups: [...value.snapshot.groups, { ...value.snapshot.groups[0], id: 'consult-2' }] } }
    const { api, wrapper } = setup(value); await flushPromises()
    await wrapper.get('textarea').setValue('Draft one')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter', isComposing: true })
    expect(api.send).not.toHaveBeenCalled()
    changed(next); await nextTick()
    expect(wrapper.get('textarea').element.value).toBe('')
    await wrapper.get('textarea').setValue('Draft two')
    changed(value); await nextTick()
    expect(wrapper.get('textarea').element.value).toBe('Draft one')
    await wrapper.get('main').trigger('keydown', { key: 'Escape' })
    expect(api.close).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    expect(localStorage.getItem('veil-consult-draft-consult-2')).toBe('Draft two')
    expect(api.onChanged.mock.results[0].value).toHaveBeenCalledTimes(1)
  })

  it('does not resurrect a live reply once the authoritative saved reply arrives', () => {
    const snapshot = { messages: [{ id: 'saved', groupId: 'consult-1', role: 'agent', content: 'Saved', trace: { agentRunId: 'attempt' } }],
      runs: [{ groupId: 'consult-1', agentRuns: [{ kind: 'codex', agentRunId: 'attempt', output: 'Streamed' }] }] }
    expect(consultationRows(snapshot, 'consult-1', 'codex')).toHaveLength(1)
    expect(consultationRows(snapshot, 'consult-1', 'codex')[0].id).toBe('saved')
  })
})

describe('Agent tear-off', () => {
  function mountDrag(open, updated = () => {}, group = null, select = () => {}) {
    return mount(defineComponent({ setup() { onUpdated(updated); return { tear: useAgentTearOff(open), group, select, agent: { kind: 'codex', ready: true } } },
      template: '<aside class="sidebar"><button @pointerdown="tear.start($event, agent, group)" @contextmenu="tear.context($event, agent, group)" @keydown.shift.f10.prevent="tear.context($event, agent, group)" @click.capture="tear.click" @click="select">Codex</button><div v-if="tear.preview.value" :ref="tear.setPreviewElement" class="agent-consultation-preview">{{ tear.preview.value.pending ? "Opening" : "Dragging" }}</div><section v-if="tear.menu.value" class="agent-consultation-menu"><button @click="tear.openMenuAgent">Open</button></section></aside>' }), { attachTo: document.body })
  }
  function pointer(target, type, x, y = 30) {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: y, screenX: x + 100, screenY: y + 100 }))
  }
  it('drags the exact existing chat, preserves ordinary clicks and suppresses the post-drop click', async () => {
    const open = vi.fn(), select = vi.fn(), group = { id: 'existing-chat', name: 'First question summary' }
    const wrapper = mountDrag(open, () => {}, group, select)
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ right: 200 })
    const button = wrapper.get('button')
    await button.trigger('click'); expect(select).toHaveBeenCalledOnce()
    pointer(button.element, 'pointerdown', 30); pointer(window, 'pointermove', 350)
    await nextTick()
    expect(wrapper.vm.tear.preview.value.title).toBe(group.name)
    pointer(window, 'pointerup', 350)
    await button.trigger('click')
    expect(select).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith({ kind: 'codex', groupId: group.id, point: { x: 450, y: 130 } })
    wrapper.unmount()
  })

  it('offers an existing chat through right click and Shift+F10, with Escape focus recovery', async () => {
    const open = vi.fn(), wrapper = mountDrag(open, () => {}, { id: 'existing-chat', name: 'Old chat' })
    const button = wrapper.get('button')
    await button.trigger('contextmenu', { clientX: 40, clientY: 50, screenX: 140, screenY: 150 })
    await wrapper.get('.agent-consultation-menu button').trigger('click')
    expect(open).toHaveBeenCalledWith({ kind: 'codex', groupId: 'existing-chat', point: { x: 140, y: 150 } })
    await button.trigger('keydown', { key: 'F10', shiftKey: true })
    expect(wrapper.find('.agent-consultation-menu').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await nextTick()
    expect(wrapper.find('.agent-consultation-menu').exists()).toBe(false)
    expect(document.activeElement).toBe(button.element)
    expect(open).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
  it('keeps normal clicks intact, opens only outside the sidebar and cancels on Escape', async () => {
    const open = vi.fn(), wrapper = mountDrag(open)
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ right: 200 })
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointerup', 31)
    expect(open).not.toHaveBeenCalled()
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 300)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    pointer(window, 'pointerup', 300)
    expect(open).not.toHaveBeenCalled()
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 350)
    pointer(window, 'pointerup', 350)
    expect(open).toHaveBeenCalledWith({ kind: 'codex', point: { x: 450, y: 130 } })
    expect(document.body.classList.contains('agent-tearing-off')).toBe(false)
    wrapper.unmount()
  })

  it('moves only the composited transform without rerendering its sidebar on each pointer frame', async () => {
    const callbacks = new Map(); let nextFrame = 0
    vi.stubGlobal('requestAnimationFrame', callback => { callbacks.set(++nextFrame, callback); return nextFrame })
    vi.stubGlobal('cancelAnimationFrame', id => callbacks.delete(id))
    const tick = async () => { const batch = [...callbacks.values()]; callbacks.clear(); batch.forEach(fn => fn(16)); await nextTick() }
    const updated = vi.fn(), open = vi.fn(), wrapper = mountDrag(open, updated)
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ right: 200 })
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 280)
    await nextTick(); await tick()
    const ghost = wrapper.get('.agent-consultation-preview').element
    updated.mockClear()
    for (let n = 0; n < 40; n++) { pointer(window, 'pointermove', 300 + n); await tick() }
    expect(updated).not.toHaveBeenCalled()
    expect(ghost.style.transform).toBe('translate3d(355px, 46px, 0)')
    expect(ghost.style.left).toBe('')
    expect(ghost.style.top).toBe('')
    expect(open).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await nextTick()
    expect(wrapper.find('.agent-consultation-preview').exists()).toBe(false)
    expect(callbacks.size).toBe(0)
    wrapper.unmount(); vi.unstubAllGlobals()
  })

  it('keeps its landing card until opening completes and prevents older opens from dismissing a new drag', async () => {
    let finish
    const open = vi.fn(() => new Promise(resolve => { finish = resolve })), wrapper = mountDrag(open)
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ right: 200 })
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 300); await nextTick()
    pointer(window, 'pointerup', 300); await nextTick()
    expect(wrapper.get('.agent-consultation-preview').text()).toBe('Opening')
    expect(document.body.classList.contains('agent-tearing-off')).toBe(false)
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 320); await nextTick()
    finish(); await flushPromises()
    expect(wrapper.get('.agent-consultation-preview').text()).toBe('Dragging')
    window.dispatchEvent(new Event('blur')); await nextTick()
    expect(wrapper.find('.agent-consultation-preview').exists()).toBe(false)
    wrapper.unmount()
  })

  it('removes landing cards when an open fails and releases captured pointers when cancelled', async () => {
    const open = vi.fn().mockRejectedValue(new Error('failed')), wrapper = mountDrag(open)
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ right: 200 })
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 300); await nextTick()
    pointer(window, 'pointerup', 300); await flushPromises()
    expect(wrapper.find('.agent-consultation-preview').exists()).toBe(false)
    pointer(wrapper.get('button').element, 'pointerdown', 30)
    pointer(window, 'pointermove', 300); await nextTick()
    wrapper.get('button').element.dispatchEvent(new Event('lostpointercapture')); await nextTick()
    pointer(window, 'pointerup', 300)
    expect(open).toHaveBeenCalledOnce()
    expect(wrapper.find('.agent-consultation-preview').exists()).toBe(false)
    wrapper.unmount()
  })
})

it('settles the sidebar handoff only after the native opening promise finishes, including failures', async () => {
  let openConsultation, finish
  const completed = vi.fn(), showError = vi.fn()
  const api = ref({ consultation: { open: vi.fn(() => new Promise(resolve => { finish = resolve })) } })
  const wrapper = mount(defineComponent({ setup() { ({ openConsultation } = useConsultationLauncher({ api, activeGroup: ref({ id: 'main' }), draft: ref(''), selectGroup: vi.fn(), nextTick, showError })); return () => null } }))
  const opening = openConsultation({ kind: 'codex' }, completed)
  expect(completed).not.toHaveBeenCalled()
  finish(); await opening
  expect(completed).toHaveBeenCalledOnce()
  api.value.consultation.open.mockRejectedValueOnce(new Error('failed'))
  await openConsultation({ kind: 'codex' }, completed)
  expect(completed).toHaveBeenCalledTimes(2)
  expect(showError).toHaveBeenCalledOnce()
  wrapper.unmount()
})

it('opens existing history without unrelated quotes or draft changes and explicitly creates new Agent consultations', async () => {
  let openConsultation
  const draft = ref('Unsent main draft'), api = ref({ consultation: { open: vi.fn(async () => true) } })
  const selected = document.createElement('div'); selected.className = 'message-answer'; document.body.append(selected)
  vi.spyOn(window, 'getSelection').mockReturnValue({ anchorNode: { parentElement: selected }, isCollapsed: false, toString: () => 'Unrelated selected paragraph' })
  const activeGroup = ref({ id: 'main' })
  const wrapper = mount(defineComponent({ setup() { ({ openConsultation } = useConsultationLauncher({ api, activeGroup, draft, selectGroup: vi.fn(), nextTick, showError: vi.fn() })); return () => null } }))
  document.dispatchEvent(new Event('selectionchange'))
  await openConsultation({ kind: 'codex', groupId: 'old-chat', point: { x: 50, y: 100 } })
  expect(api.value.consultation.open).toHaveBeenLastCalledWith({ kind: 'codex', groupId: 'old-chat', point: { x: 50, y: 100 } })
  expect(draft.value).toBe('Unsent main draft')
  activeGroup.value = null; await nextTick()
  await openConsultation({ kind: 'codex' })
  expect(api.value.consultation.open).toHaveBeenLastCalledWith({ kind: 'codex', point: undefined, newSession: true, sourceGroupId: '', selection: '' })
  expect(draft.value).toBe('Unsent main draft')
  wrapper.unmount()
})

it('adds a referenced answer to the existing main draft without sending', async () => {
  let callback
  const draft = ref('Existing draft'), selectGroup = vi.fn(), api = ref({ consultation: { onReference: fn => { callback = fn; return vi.fn() } } })
  const wrapper = mount(defineComponent({ setup() { useConsultationLauncher({ api, activeGroup: ref({ id: 'main' }), draft, selectGroup, nextTick, showError: vi.fn() }); return () => null } }))
  await callback({ groupId: 'main', agent: 'Codex', text: 'Another perspective' })
  expect(selectGroup).toHaveBeenCalledWith('main')
  expect(draft.value).toBe('Existing draft\n\nCodex:\n> Another perspective')
  wrapper.unmount()
})

it('quotes into the native Harness composer and reports unavailable native input without changing drafts', async () => {
  let callback
  const draft = ref('Existing main draft'), appendNativeQuote = vi.fn().mockResolvedValue(true), showError = vi.fn()
  const api = ref({ consultation: { onReference: fn => { callback = fn; return vi.fn() } }, harnessSessions: { showNative: vi.fn() } })
  const activeGroup = ref({ id: 'harness', conversationType: 'direct', directAgentKind: 'deepseek-harness' })
  const wrapper = mount(defineComponent({ setup() { useConsultationLauncher({ api, activeGroup, draft, selectGroup: vi.fn(), nextTick, showError, appendNativeQuote }); return () => null } }))
  await callback({ groupId: 'harness', agent: 'Claude', text: 'Second opinion' })
  expect(appendNativeQuote).toHaveBeenCalledWith('Claude:\n> Second opinion')
  expect(draft.value).toBe('Existing main draft')
  appendNativeQuote.mockRejectedValueOnce(new Error('HARNESS_QUOTE_UNAVAILABLE'))
  await callback({ groupId: 'harness', agent: 'Claude', text: 'Try again' })
  expect(showError).toHaveBeenCalledOnce()
  expect(draft.value).toBe('Existing main draft')
  wrapper.unmount()
})

it('places Harness references in the unified draft when the native workspace is not open', async () => {
  let callback
  const draft = ref('Existing draft'), appendNativeQuote = vi.fn()
  const api = ref({ consultation: { onReference: fn => { callback = fn; return vi.fn() } }, harnessSessions: { showNative: vi.fn() } })
  const activeGroup = ref({ id: 'harness', conversationType: 'direct', directAgentKind: 'deepseek-harness' })
  const wrapper = mount(defineComponent({ setup() { useConsultationLauncher({ api, activeGroup, draft, selectGroup: vi.fn(), nextTick,
    showError: vi.fn(), appendNativeQuote, nativeOpen: () => false }); return () => null } }))
  await callback({ groupId: 'harness', agent: 'Claude', text: 'Shared answer' })
  expect(draft.value).toBe('Existing draft\n\nClaude:\n> Shared answer')
  expect(appendNativeQuote).not.toHaveBeenCalled()
  wrapper.unmount()
})
