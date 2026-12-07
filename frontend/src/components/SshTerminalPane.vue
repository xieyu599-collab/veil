<template><div ref="element" class="ssh-terminal-pane" :aria-label="t('terminal.title')"></div></template>
<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { desktopApi } from '../desktop.js'
import { t } from '../i18n.js'
const props = defineProps({ id: { type: String, required: true }, active: Boolean })
const emit = defineEmits(['state', 'error']), element = ref(null), api = desktopApi()?.sshTerminal
let terminal, fit, observer, unsubscribe, input, frame = 0, disposed = false, started = false
let lastCols = 0, lastRows = 0, inputFrame = 0, pendingInput = '', ended = false
const failureMessages = Object.freeze({ HOST_KEY: 'terminal.hostKeyError', AUTH: 'terminal.authError',
  NETWORK: 'terminal.networkError', IDENTITY: 'terminal.identityError', CONFIG: 'terminal.configError', UNKNOWN: 'terminal.unknownError' })
function queueInput(data) {
  if (!started || disposed) return
  pendingInput += data
  if (inputFrame) return
  inputFrame = requestAnimationFrame(() => {
    inputFrame = 0
    const data = pendingInput
    pendingInput = ''
    if (!started || disposed) return
    // Coalesce keystrokes once per frame and bound pasted input per IPC call.
    for (let offset = 0; offset < data.length;) {
      let end = Math.min(offset + 16384, data.length)
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--
      void api.input(props.id, data.slice(offset, end)).catch(() => {
        if (!disposed) emit('error', t('terminal.inputError'))
      })
      offset = end
    }
  })
}
function fitTerminal() {
  if (frame || disposed) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (!props.active || !element.value?.clientWidth || !terminal) return
    fit.fit()
    if (started && (terminal.cols !== lastCols || terminal.rows !== lastRows)) {
      lastCols = terminal.cols; lastRows = terminal.rows
      void api.resize(props.id, lastCols, lastRows).catch(() => {})
    }
  })
}
watch(() => props.active, async value => { if (value) { await nextTick(); fitTerminal(); terminal?.focus() } })
onMounted(async () => {
  terminal = new Terminal({ cursorBlink: false, fontSize: 14, lineHeight: 1.2, scrollback: 5000,
    fontFamily: 'Cascadia Mono, Consolas, monospace', allowProposedApi: false,
    theme: { background: '#171717', foreground: '#d4d4d4', cursor: '#d4d4d4', selectionBackground: '#ffffff30' } })
  fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(element.value)
  // Remote escape sequences must never read/write the local clipboard.
  terminal.parser.registerOscHandler(52, () => true)
  unsubscribe = api.onEvent(event => {
    if (event.id !== props.id || disposed) return
    if (event.type === 'data') terminal.write(event.data, () => { if (!disposed) void api.acknowledge(props.id, event.seq).catch(() => {}) })
    else if (event.type === 'state' && event.state === 'active') emit('state', 'active')
    else if (event.type === 'exit' || event.type === 'overflow') {
      if (ended) return
      started = false; ended = true; pendingInput = ''; emit('state', 'closed')
      const failure = event.type === 'overflow' ? 'terminal.overflow' : Object.hasOwn(failureMessages, event.reason) ? failureMessages[event.reason] : null
      const message = t(failure || 'terminal.ended', { code: event.exitCode ?? -1 })
      terminal.write(`\r\n\x1b[90m${message}\x1b[0m\r\n`)
      if (failure) emit('error', message)
    }
  })
  input = terminal.onData(queueInput)
  observer = new ResizeObserver(fitTerminal); observer.observe(element.value)
  await nextTick()
  if (disposed) return
  fit.fit()
  try {
    emit('state', 'connecting')
    await api.start(props.id, Math.max(2, terminal.cols), Math.max(2, terminal.rows))
    if (disposed || ended) return
    started = true; if (props.active) terminal.focus(); fitTerminal()
  } catch (e) {
    if (!disposed) {
      const code = e?.message || ''
      const message = /SSH_MISSING/.test(code) ? 'terminal.sshMissing'
        : /LAUNCH_DENIED/.test(code) ? 'terminal.launchDenied'
          : /PTY_UNAVAILABLE/.test(code) ? 'terminal.ptyUnavailable' : 'terminal.error'
      ended = true; emit('state', 'closed'); emit('error', t(message))
    }
  }
})
onBeforeUnmount(() => { disposed = true; pendingInput = ''; cancelAnimationFrame(frame); cancelAnimationFrame(inputFrame); observer?.disconnect(); unsubscribe?.(); input?.dispose(); terminal?.dispose() })
</script>
<style scoped>.ssh-terminal-pane { flex: 1; min-height: 0; min-width: 0; overflow: hidden; }.ssh-terminal-pane :deep(.xterm) { height: 100%; }</style>
