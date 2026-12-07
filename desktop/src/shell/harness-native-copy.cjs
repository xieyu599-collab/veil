const labels = require('./harness-copy-labels.json')
const { markdownReport, validTurn, MAX_REPORT_LENGTH } = require('./harness-report-copy.cjs')

class HarnessNativeCopy {
  constructor({ getContents, getWindow, getHarness, Menu, clipboard, dialog }) {
    Object.assign(this, { getContents, getWindow, getHarness, Menu, clipboard, dialog })
    this.generation = 0
    this.copyGeneration = 0
  }
  current(contents) {
    try { return contents === this.getContents() } catch { return false }
  }
  async show(contents, params) {
    const generation = ++this.generation
    if (!this.current(contents) || params.isEditable || !Number.isFinite(params.x) || !Number.isFinite(params.y)) return
    try {
      // Only read public DOM coordinates. No React internals, injected event
      // handlers, source mutations, page-supplied URLs or preload bridge.
      const target = await contents.executeJavaScript(`(() => {
        const element = document.elementFromPoint(${Math.round(params.x)}, ${Math.round(params.y)})
        const row = element?.closest('[data-chat-flow-kind="assistant-step"], [data-chat-flow-kind="turn-tail"]')
        const session = row?.closest('[data-conversation-session]')
        if (!row || !session) return null
        const turn = row.getAttribute('data-chat-turn')
        if (!turn || !/^\\d+$/.test(turn)) return null
        return { sessionId: session.getAttribute('data-conversation-session'), turn: Number(turn) }
      })()`)
      if (!validTurn(target) || !this.current(contents) || generation !== this.generation) return
      const win = this.getWindow()
      const lang = await win.webContents.executeJavaScript('document.documentElement.lang')
      const text = labels[String(lang).toLowerCase().startsWith('zh') ? 'zh' : 'en']
      if (!this.current(contents) || generation !== this.generation) return
      const template = []
      if (params.selectionText) template.push({ label: text['harnessCopy.selection'], click: () => { if (this.current(contents)) contents.copy() } }, { type: 'separator' })
      for (const report of [false, true]) template.push({ label: text[report ? 'harnessCopy.report' : 'harnessCopy.turn'],
        click: () => { void this.copy(contents, target, report, text) } })
      this.Menu.buildFromTemplate(template).popup({ window: win })
    } catch { /* A closed or changed document must not open a stale menu. */ }
  }
  async copy(contents, target, report, text) {
    const generation = ++this.copyGeneration
    try {
      if (!this.current(contents)) return
      const replies = await this.getHarness().readCopyableTurn(target)
      if (!this.current(contents) || generation !== this.copyGeneration) return
      const visibleSessions = await contents.executeJavaScript(`Array.from(document.querySelectorAll('[data-conversation-session]'))
        .filter(element => element.getClientRects().length).map(element => element.getAttribute('data-conversation-session'))`)
      if (!this.current(contents) || generation !== this.copyGeneration || !Array.isArray(visibleSessions) || !visibleSessions.includes(target.sessionId)) return
      // A report export must identify exactly one document. Never guess between
      // several reports or combine unrelated code fragments.
      let value
      if (report) {
        const reports = replies.map(markdownReport).filter(value => value !== null)
        if (reports.length !== 1) throw new Error('HARNESS_REPORT_AMBIGUOUS')
        value = reports[0]
      } else value = replies.join('\n\n')
      if (typeof value !== 'string' || !value.trim() || value.length > MAX_REPORT_LENGTH) throw new Error('HARNESS_COPY_UNAVAILABLE')
      await this.clipboard.writeText(value)
    } catch (error) {
      const win = this.getWindow()
      if (!this.current(contents) || generation !== this.copyGeneration || !win || win.isDestroyed()) return
      await this.dialog.showMessageBox(win, { type: 'error', title: text['harnessCopy.failed'],
        message: text['harnessCopy.failed'], detail: text[error.message === 'HARNESS_REPORT_AMBIGUOUS' ? 'harnessCopy.noReport' : 'harnessCopy.unavailable'] }).catch(() => {})
    }
  }
}

module.exports = { HarnessNativeCopy }
