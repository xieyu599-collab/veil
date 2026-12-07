import { afterEach, expect, it, vi } from 'vitest'
import { copyText } from '../../clipboard.js'

const originalClipboard = navigator.clipboard
const originalExec = document.execCommand
afterEach(() => {
  delete window.veilDesktop
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: originalClipboard })
  if (originalExec) document.execCommand = originalExec
  else delete document.execCommand
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

it('uses native text writes, preserving whitespace, without browser permissions or focus changes', async () => {
  const writeText = vi.fn(async () => true), browser = vi.fn()
  window.veilDesktop = { isDesktop: true, clipboard: { writeText } }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: browser } })
  const input = document.createElement('textarea')
  document.body.append(input); input.value = 'draft'; input.focus(); input.setSelectionRange(1, 3)
  await copyText('中文\n  code\t😀\n')
  expect(writeText).toHaveBeenCalledWith('中文\n  code\t😀\n')
  expect(browser).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3])
})

it.each(['reject', 'false', 'missing'])('surfaces %s native failure without browser fallback or false success', async mode => {
  const browser = vi.fn(), exec = vi.fn(() => true)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: browser } })
  document.execCommand = exec
  window.veilDesktop = { isDesktop: true, ...(mode === 'missing' ? {} : { clipboard: { writeText: mode === 'reject' ? vi.fn().mockRejectedValue(new Error('failure')) : vi.fn(async () => false) } }) }
  await expect(copyText('text')).rejects.toThrow()
  expect(browser).not.toHaveBeenCalled(); expect(exec).not.toHaveBeenCalled()
})

it('retains browser preview fallback and restores draft selection and focus', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
  document.execCommand = vi.fn(() => true)
  const input = document.createElement('textarea')
  document.body.append(input); input.value = 'draft'; input.focus(); input.setSelectionRange(1, 4)
  await copyText('text')
  expect(document.execCommand).toHaveBeenCalledWith('copy')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 4])
  expect(document.querySelectorAll('textarea')).toHaveLength(1)
})
