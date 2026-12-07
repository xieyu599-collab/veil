import DOMPurify from 'dompurify'
import { marked, Renderer } from 'marked'

// Match rendered top-level fences back to their source only when copying.
// Marked expands leading tabs before rendering; copying should retain them.
// Nested/HTML code that cannot be matched safely keeps the displayed text.
export function codeCopyText(content, displayedText) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n')
  let fence = null, body = []
  function matchedBody(closed = false) {
    const original = body.join('\n') + (closed ? '\n' : '')
    const rendered = original.replace(/^( *)(\t+)/gm, (_, spaces, tabs) => spaces + '    '.repeat(tabs.length))
    return rendered.replace(/\n$/, '') + '\n' === displayedText ? original : null
  }
  for (const line of lines) {
    if (!fence) {
      const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line)
      if (opening && !(opening[2][0] === '`' && opening[3].includes('`'))) {
        fence = { character: opening[2][0], length: opening[2].length, indent: opening[1].length }
        body = []
      }
      continue
    }
    const closing = /^ {0,3}(`+|~+)\s*$/.exec(line)
    if (closing && closing[1][0] === fence.character && closing[1].length >= fence.length) {
      const result = matchedBody(true)
      if (result !== null) return result
      fence = null
    } else {
      body.push(line.replace(new RegExp(`^ {0,${fence.indent}}`), ''))
    }
  }
  if (fence) {
    const result = matchedBody()
    if (result !== null) return result.endsWith('\n') ? result : result + '\n'
  }
  return displayedText
}

// Keep source text attached to a specific parsed block, including duplicate blocks.
// The lexer expands leading tabs, so map top-level raw token boundaries back to
// the original lines before rendering. Nested blocks retain the lexer's text.
function markdownCodeSources(content, tokens) {
  const source = content.replace(/\r\n?/g, '\n')
  const offsets = new Map([[0, 0]])
  let originalOffset = 0, normalizedOffset = 0
  for (const line of source.split('\n')) {
    const normalizedLength = line.replace(/^( *)(\t+)/, (_, spaces, tabs) => spaces + '    '.repeat(tabs.length)).length
    offsets.set(normalizedOffset + normalizedLength, originalOffset + line.length)
    originalOffset += line.length + 1
    normalizedOffset += normalizedLength + 1
    offsets.set(normalizedOffset, originalOffset)
  }
  offsets.set(normalizedOffset - 1, source.length)
  const normalized = source.replace(/^( *)(\t+)/gm, (_, spaces, tabs) => spaces + '    '.repeat(tabs.length))
  const originals = new Map()
  let cursor = 0
  for (const token of tokens) {
    const start = normalized.indexOf(token.raw, cursor)
    if (start < 0) continue
    cursor = start + token.raw.length
    if (token.type !== 'code' || token.codeBlockStyle === 'indented') continue
    const begin = offsets.get(start), end = offsets.get(cursor)
    if (begin !== undefined && end !== undefined) originals.set(token, source.slice(begin, end))
  }
  const blocks = []
  marked.walkTokens(tokens, token => {
    if (token.type !== 'code') return
    const displayed = token.text.replace(/\n$/, '') + '\n'
    blocks.push(originals.has(token) ? codeCopyText(originals.get(token), displayed) : displayed)
  })
  return blocks
}

export function renderMarkdown(content, mentionProfiles = [], codeSources) {
  const source = String(content || '')
  let rendered
  if (codeSources) {
    const tokens = marked.lexer(source, { breaks: true, gfm: true })
    codeSources.push(...markdownCodeSources(source, tokens))
    const renderer = new Renderer()
    const renderCode = renderer.code.bind(renderer)
    let index = 0
    renderer.code = (...args) => renderCode(...args).replace('<pre>', `<pre data-copy-block="${index++}">`)
    rendered = marked.parser(tokens, { breaks: true, gfm: true, renderer })
  } else {
    rendered = marked.parse(source, { breaks: true, gfm: true })
  }
  const html = DOMPurify.sanitize(rendered)
  if (!mentionProfiles.length) return html
  const aliases = mentionProfiles.flatMap(({ kind, label }) => (
    [...new Set([kind, label, String(label || '').replace(/\s+(?:code|cli|agent)$/iu, '')])]
      .filter(Boolean).map(alias => ({ kind, alias }))
  )).sort((left, right) => right.alias.length - left.alias.length)
  if (!aliases.length) return html
  const pattern = new RegExp(`(^|[^A-Za-z0-9_@/\\\\])@(${aliases.map(({ alias }) => (
    alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  )).join('|')})(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])`, 'giu')
  const fragment = DOMPurify.sanitize(html, { RETURN_DOM_FRAGMENT: true })
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('a, code, pre, blockquote')) nodes.push(walker.currentNode)
  }
  for (const node of nodes) {
    const text = node.textContent
    const matches = [...text.matchAll(pattern)]
    if (!matches.length) continue
    const replacement = document.createDocumentFragment()
    let cursor = 0
    for (const match of matches) {
      const start = match.index + match[1].length
      replacement.append(document.createTextNode(text.slice(cursor, start)))
      const mention = document.createElement('span')
      mention.className = 'agent-inline-mention'
      mention.dataset.agentKind = aliases.find(({ alias }) => alias.toLowerCase() === match[2].toLowerCase()).kind
      mention.textContent = `@${match[2]}`
      replacement.append(mention)
      cursor = start + match[2].length + 1
    }
    replacement.append(document.createTextNode(text.slice(cursor)))
    node.replaceWith(replacement)
  }
  const container = document.createElement('div')
  container.append(fragment)
  return container.innerHTML
}
