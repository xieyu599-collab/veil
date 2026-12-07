import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MarkdownMessage from '../../components/MarkdownMessage.vue'
import { codeCopyText, renderMarkdown } from '../../markdown.js'

afterEach(() => {
  delete window.veilDesktop
  vi.restoreAllMocks()
})

describe('Markdown messages', () => {
  it('copies matching fenced source tabs while keeping unmatched HTML and nested code as displayed', () => {
    expect(codeCopyText('```js\n\tfirst\n  second\n```', '    first\n  second\n')).toBe('\tfirst\n  second\n')
    expect(codeCopyText('~~~text\n\tfirst\n~~~~', '    first\n')).toBe('\tfirst\n')
    expect(codeCopyText('```js\n\tfirst\n', '    first\n')).toBe('\tfirst\n')
    expect(codeCopyText('```js\n\tfirst\n\n```', '    first\n\n')).toBe('\tfirst\n\n')
    expect(codeCopyText('```js\nother\n```\n\n<pre><code>different</code></pre>', 'different')).toBe('different')
    expect(codeCopyText('> ```\n> \tfirst\n> ```', '    first\n')).toBe('    first\n')
  })

  const mentionProfiles = [
    { kind: 'claude', label: 'Claude Code' },
    { kind: 'pi', label: 'Pi Agent' },
  ]

  it('highlights group Agent mentions in prose without moving them to a footer', async () => {
    const wrapper = mount(MarkdownMessage, {
      props: { content: '方案已确定，@Claude Code 请核对。随后请 **@pi** 评审。继续执行。', mentionProfiles },
    })
    expect(wrapper.findAll('.agent-inline-mention').map(node => node.text()))
      .toEqual(['@Claude Code', '@pi'])
    expect(wrapper.get('[data-agent-kind="claude"]').text()).toBe('@Claude Code')
    expect(wrapper.text()).toBe('方案已确定，@Claude Code 请核对。随后请 @pi 评审。继续执行。')
    await wrapper.setProps({ content: '请 @Pi Agent 继续。' })
    expect(wrapper.get('.agent-inline-mention').text()).toBe('@Pi Agent')
  })

  it('does not decorate code, quotes, links, email, partial names or nonmembers', () => {
    const content = '`@pi`\n\n```text\n@claude\n```\n\n> @pi\n\n[@pi](https://example.com/@pi) user@pi.dev @pilot @unknown /@pi @pi.'
    const wrapper = mount(MarkdownMessage, { props: { content, mentionProfiles } })
    expect(wrapper.findAll('.agent-inline-mention').map(node => node.text())).toEqual(['@pi'])
    expect(wrapper.get('a').attributes('href')).toBe('https://example.com/@pi')
  })

  it('keeps mention labels as text and sanitizes HTML when decorating mentions', () => {
    const html = renderMarkdown('@pi <img src=x onerror=alert(1)>', mentionProfiles)
    expect(html).toContain('agent-inline-mention')
    expect(html).not.toContain('onerror')
    expect(renderMarkdown('@pi')).not.toContain('agent-inline-mention')
  })

  it('renders ordinary GitHub-flavored Markdown through the message component', () => {
    const content = '**Decision**\n\n- Keep the local workflow\n- Add a focused test'
    const html = renderMarkdown(content)

    expect(html).toContain('<strong>Decision</strong>')
    expect(html).toContain('<li>Keep the local workflow</li>')

    const wrapper = mount(MarkdownMessage, { props: { content } })
    expect(wrapper.classes()).toEqual(expect.arrayContaining(['message-content', 'markdown-body']))
    expect(wrapper.get('strong').text()).toBe('Decision')
    expect(wrapper.findAll('li').map(item => item.text()))
      .toEqual(['Keep the local workflow', 'Add a focused test'])
  })

  it('defers offscreen Markdown parsing until the message approaches the viewport', async () => {
    let observerCallback
    const observe = vi.fn()
    const unobserve = vi.fn()
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback, options) {
        observerCallback = callback
        expect(options.rootMargin).toBe('900px 0px')
      }
      observe = observe
      unobserve = unobserve
    })
    const wrapper = mount(MarkdownMessage, {
      props: { content: '**Deferred answer**', deferUntilVisible: true },
    })

    expect(wrapper.html()).not.toContain('<strong>')
    expect(wrapper.text()).toBe('**Deferred answer**')
    expect(observe).toHaveBeenCalledWith(wrapper.element)
    await wrapper.setProps({ content: '**Updated deferred answer**' })
    expect(wrapper.text()).toBe('**Updated deferred answer**')
    observerCallback([{ target: wrapper.element, isIntersecting: true }])
    await flushPromises()

    expect(wrapper.get('strong').text()).toBe('Updated deferred answer')
    expect(unobserve).toHaveBeenCalledWith(wrapper.element)
    wrapper.unmount()
  })

  it('renders evidence tables and heading syntax while preserving unmatched markers and literal code', () => {
    const content = '## Verified mapping\n\nCAS** is an unmatched marker.\n\n| Item | Value | Source |\n|---|---|---|\n| H5 | `https://example.edu.cn:8081/attendance` | `INDEX.md:10` |\n\n**Cross-origin** uses `ticket`.'
    const wrapper = mount(MarkdownMessage, { props: { content } })
    expect(wrapper.get('h2').text()).toBe('Verified mapping')
    expect(wrapper.findAll('th').map(cell => cell.text())).toEqual(['Item', 'Value', 'Source'])
    expect(wrapper.get('tbody td code').text()).toBe('https://example.edu.cn:8081/attendance')
    expect(wrapper.get('strong').text()).toBe('Cross-origin')
    expect(wrapper.text()).toContain('CAS** is an unmatched marker.')
    wrapper.unmount()
  })

  it('removes executable HTML and unsafe link protocols', () => {
    const content = [
      '<img src="x" onerror="alert(1)">',
      '<script>alert(2)</script>',
      '<a href="javascript:alert(3)">unsafe</a>',
    ].join('\n')
    const html = renderMarkdown(content)

    expect(html).not.toContain('onerror')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('javascript:')

    const wrapper = mount(MarkdownMessage, { props: { content } })
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.get('img').attributes('onerror')).toBeUndefined()
    expect(wrapper.get('a').attributes('href')).toBeUndefined()
  })

  it('adds a copy action to fenced code blocks', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const wrapper = mount(MarkdownMessage, {
      props: { content: '```js\nconst answer = 42\n```' },
    })
    await flushPromises()

    const button = wrapper.get('.code-copy-button')
    expect(button.attributes('aria-label')).toBeTruthy()
    await button.trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('const answer = 42\n')
    expect(button.attributes('data-copy-state')).toBe('success')
    expect(button.find('svg').exists()).toBe(true)
    wrapper.unmount()
  })

  it('waits for native completion and reports copy failures without a success icon', async () => {
    let resolveCopy
    const writeText = vi.fn(() => new Promise(resolve => { resolveCopy = resolve }))
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content: '```text\n中文\n  exact\t😀\n```' } })
    await flushPromises()
    const button = wrapper.get('.code-copy-button')
    await button.trigger('click')
    expect(writeText).toHaveBeenCalledWith('中文\n  exact\t😀\n')
    expect(button.attributes('data-copy-state')).toBeUndefined()
    await button.trigger('click')
    expect(writeText).toHaveBeenCalledTimes(1)
    resolveCopy(true); await flushPromises()
    expect(button.attributes('data-copy-state')).toBe('success')
    writeText.mockRejectedValueOnce(new Error('denied'))
    await button.trigger('click'); await flushPromises()
    expect(button.attributes('data-copy-state')).toBe('error')
    expect(button.attributes('aria-label')).not.toBe('Copied')
    expect(button.attributes('title')).toBe(button.attributes('aria-label'))
    wrapper.unmount()
  })

  it('handles a code block replaced during an in-flight native copy and copies the latest streaming text', async () => {
    let resolveCopy
    const writeText = vi.fn(() => new Promise(resolve => { resolveCopy = resolve }))
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content: '```text\nfirst\n```' } })
    await flushPromises()
    await wrapper.get('.code-copy-button').trigger('click')
    const originalButton = wrapper.get('.code-copy-button').element
    await wrapper.setProps({ content: '```text\nfirst extended\nsecond\n```' })
    await flushPromises()
    expect(wrapper.findAll('.code-copy-button')).toHaveLength(1)
    expect(wrapper.get('.code-copy-button').element).toBe(originalButton)
    resolveCopy(true); await flushPromises()
    expect(wrapper.get('.code-copy-button').attributes('data-copy-state')).toBe('success')
    writeText.mockResolvedValueOnce(true)
    await wrapper.get('.code-copy-button').trigger('click'); await flushPromises()
    expect(writeText).toHaveBeenLastCalledWith('first extended\nsecond\n')
    expect(wrapper.get('.code-copy-button').attributes('data-copy-state')).toBe('success')
    wrapper.unmount()
  })

  it('copies each duplicate block from its own source and excludes Markdown fences', async () => {
    const writeText = vi.fn(async () => true)
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content: [
      '```text\n\tduplicate\n```',
      '```text\n    duplicate\n```',
      '```markdown\n## Report\n\n**Evidence**\n```',
    ].join('\n\n') } })
    await flushPromises()
    const buttons = wrapper.findAll('.code-copy-button')
    for (const button of buttons) { await button.trigger('click'); await flushPromises() }
    expect(writeText.mock.calls.map(([text]) => text)).toEqual([
      '\tduplicate\n', '    duplicate\n', '## Report\n\n**Evidence**\n',
    ])
    wrapper.unmount()
  })

  it('discards pending feedback when a different block replaces the copied block', async () => {
    let finish
    const writeText = vi.fn(() => new Promise(resolve => { finish = resolve }))
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content: '```text\nold\n```' } })
    const oldButton = wrapper.get('.code-copy-button').element
    await wrapper.get('.code-copy-button').trigger('click')
    await wrapper.setProps({ content: '```text\nnew\n```' })
    finish(true); await flushPromises()
    expect(wrapper.get('.code-copy-button').element).not.toBe(oldButton)
    expect(wrapper.get('.code-copy-button').attributes('data-copy-state')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps a copied button, scroll position and feedback while other text streams', async () => {
    const writeText = vi.fn(async () => true)
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const content = '```text\n  code\n```'
    const wrapper = mount(MarkdownMessage, { props: { content }, attachTo: document.body })
    const pre = wrapper.get('pre').element
    pre.scrollLeft = 42
    const button = wrapper.get('.code-copy-button')
    button.element.focus()
    await button.trigger('click'); await flushPromises()
    await wrapper.setProps({ content: content + '\n\nMore text' })
    expect(wrapper.get('pre').element).toBe(pre)
    expect(pre.scrollLeft).toBe(42)
    expect(wrapper.get('.code-copy-button').element).toBe(button.element)
    expect(button.attributes('data-copy-state')).toBe('success')
    expect(document.activeElement).toBe(button.element)
    wrapper.unmount()
  })

  it('updates source tabs even when the rendered block has not changed', async () => {
    const writeText = vi.fn(async () => true)
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content: '```text\n    code\n```' } })
    await wrapper.setProps({ content: '```text\n\tcode\n```' })
    await wrapper.get('.code-copy-button').trigger('click'); await flushPromises()
    expect(writeText).toHaveBeenCalledWith('\tcode\n')
    wrapper.unmount()
  })

  it('handles nested code and raw HTML blocks without mixing up their sources', async () => {
    const writeText = vi.fn(async () => true)
    window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
    const wrapper = mount(MarkdownMessage, { props: { content:
      '<pre><code>HTML</code></pre>\n\n> ```text\n> nested\n> ```\n\n```text\n\ttop level\n```' } })
    for (const button of wrapper.findAll('.code-copy-button')) { await button.trigger('click'); await flushPromises() }
    expect(writeText.mock.calls.map(([text]) => text)).toEqual(['HTML', 'nested\n', '\ttop level\n'])
    wrapper.unmount()
  })

})
