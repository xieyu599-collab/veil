<template>
  <div
    ref="root"
    class="message-content markdown-body"
    :class="{ 'markdown-deferred-source': deferred && !visible }"
    :aria-busy="deferred && !visible ? 'true' : undefined"
  />
</template>

<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref, render, watch } from 'vue'
import { AlertCircleOutline, CheckmarkOutline, CopyOutline } from '@vicons/ionicons5'
import { locale, t } from '../i18n.js'
import { renderMarkdown } from '../markdown.js'
import { copyText } from '../clipboard.js'

const props = defineProps({
  content: {
    type: String,
    default: '',
  },
  mentionProfiles: { type: Array, default: () => [] },
  deferUntilVisible: { type: Boolean, default: false },
})

const root = ref(null)
const visible = ref(!props.deferUntilVisible || typeof IntersectionObserver !== 'function')
const deferred = computed(() => props.deferUntilVisible)
const documentContent = computed(() => {
  const sources = []
  return { html: visible.value ? renderMarkdown(props.content, props.mentionProfiles, sources) : '', sources }
})
const copyResetTimers = new Set()
let copyControls = []
let lastRenderedHtml = null

let visibilityObserver
const visibilityCallbacks = new WeakMap()

function observeVisibility(element, callback) {
  if (typeof IntersectionObserver !== 'function') {
    callback()
    return
  }
  visibilityObserver ||= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      visibilityObserver.unobserve(entry.target)
      visibilityCallbacks.get(entry.target)?.()
      visibilityCallbacks.delete(entry.target)
    }
  }, { rootMargin: '900px 0px' })
  visibilityCallbacks.set(element, callback)
  visibilityObserver.observe(element)
}

function stopObservingVisibility(element) {
  if (!element) return
  visibilityObserver?.unobserve(element)
  visibilityCallbacks.delete(element)
}

function disposeCodeCopyControl(control) {
  clearTimeout(control.button.copyResetTimer)
  copyResetTimers.delete(control.button.copyResetTimer)
  control.button.remove()
  render(null, control.iconHost)
}

function clearCodeCopyControls() {
  for (const control of copyControls) disposeCodeCopyControl(control)
  copyControls = []
}

function updateCopyLabel(button) {
  const label = t(button.dataset.copyState === 'success' ? 'conversation.copied'
    : button.dataset.copyState === 'error' ? 'conversation.copyFailed' : 'conversation.copyCode')
  button.dataset.tooltip = label
  button.setAttribute('aria-label', label)
  button.title = label
}

async function copyCode(button, iconHost, content) {
  if (button.dataset.copying === 'true') return
  button.dataset.copying = 'true'
  let copied = true
  try {
    await copyText(content)
  } catch { copied = false }
  delete button.dataset.copying
  // Streaming can replace the code block while the native write is pending.
  if (!root.value?.contains(button)) return
  const copiedLabel = t(copied ? 'conversation.copied' : 'conversation.copyFailed')
  button.dataset.tooltip = copiedLabel
  button.dataset.copyState = copied ? 'success' : 'error'
  button.setAttribute('aria-label', copiedLabel)
  button.title = copiedLabel
  render(h(copied ? CheckmarkOutline : AlertCircleOutline), iconHost)
  clearTimeout(button.copyResetTimer)
  copyResetTimers.delete(button.copyResetTimer)
  const timer = setTimeout(() => {
    const copyLabel = t('conversation.copyCode')
    button.dataset.tooltip = copyLabel
    button.setAttribute('aria-label', copyLabel)
    button.title = copyLabel
    delete button.dataset.copyState
    render(h(CopyOutline), iconHost)
    copyResetTimers.delete(timer)
  }, 1500)
  copyResetTimers.add(timer)
  button.copyResetTimer = timer
}

function handleCodeCopy(event) {
  const button = event.target.closest?.('.code-copy-button')
  if (!button || !root.value?.contains(button)) return
  event.stopPropagation()
  const control = copyControls.find(control => control.button === button)
  if (control) void copyCode(button, control.iconHost, control.source)
}

function syncCodeCopyControls(container, sources) {
  const previous = copyControls
  const next = []
  for (const pre of container.querySelectorAll('pre')) {
    const code = pre.querySelector('code')
    if (!code) continue
    const index = pre.getAttribute('data-copy-block')
    const source = index !== null && sources[Number(index)] !== undefined ? sources[Number(index)] : code.textContent || ''
    const codeMarkup = pre.innerHTML
    const old = previous[next.length]
    if (old && old.language === code.className && (source === old.source || source.startsWith(old.source.replace(/\n$/, '')))) {
      if (old.codeMarkup === codeMarkup) {
        pre.replaceWith(old.pre)
      } else {
        pre.appendChild(old.button)
        old.pre = pre
      }
      old.source = source
      old.codeMarkup = codeMarkup
      updateCopyLabel(old.button)
      next.push(old)
      continue
    }
    const button = document.createElement('button')
    const iconHost = document.createElement('span')
    const label = t('conversation.copyCode')
    button.type = 'button'
    button.className = 'code-copy-button'
    button.dataset.tooltip = label
    button.setAttribute('aria-label', label)
    button.title = label
    button.appendChild(iconHost)
    render(h(CopyOutline), iconHost)
    pre.appendChild(button)
    next.push({ pre, button, iconHost, source, codeMarkup, language: code.className })
  }
  for (const control of previous) if (!next.includes(control)) disposeCodeCopyControl(control)
  copyControls = next
}

function syncMarkdownContent() {
  const element = root.value
  if (!element) return
  if (!visible.value) {
    if (element.textContent !== props.content) element.textContent = props.content
    return
  }
  const { html, sources } = documentContent.value
  if (lastRenderedHtml === html) {
    for (const control of copyControls) {
      const index = control.pre.getAttribute('data-copy-block')
      if (index !== null && sources[Number(index)] !== undefined) control.source = sources[Number(index)]
      updateCopyLabel(control.button)
    }
    return
  }
  const focusedButton = copyControls.find(control => control.button === document.activeElement)?.button
  const container = document.createElement('div')
  container.innerHTML = html
  syncCodeCopyControls(container, sources)
  element.replaceChildren(...container.childNodes)
  lastRenderedHtml = html
  if (focusedButton && element.contains(focusedButton)) focusedButton.focus({ preventScroll: true })
}

watch([documentContent, root, visible, locale], syncMarkdownContent, { flush: 'post' })
onMounted(() => {
  root.value?.addEventListener('click', handleCodeCopy)
  if (props.deferUntilVisible && !visible.value && root.value) {
    observeVisibility(root.value, () => { visible.value = true })
  }
  syncMarkdownContent()
})
watch(() => props.deferUntilVisible, shouldDefer => {
  if (!shouldDefer) {
    stopObservingVisibility(root.value)
    visible.value = true
  } else if (!visible.value && root.value) {
    observeVisibility(root.value, () => { visible.value = true })
  }
})
onBeforeUnmount(() => {
  root.value?.removeEventListener('click', handleCodeCopy)
  stopObservingVisibility(root.value)
  clearCodeCopyControls()
})
</script>

<style scoped>
.markdown-deferred-source {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
