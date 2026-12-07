import { beforeEach, describe, expect, it } from 'vitest'

import { migrateProductPreferences, readProductPreference, writeProductPreference } from '../../product-preferences.js'

describe('Veil product preferences', () => {
  beforeEach(() => localStorage.clear())

  it('migrates a legacy preference once and keeps the Veil key authoritative', () => {
    const legacyKey = `${['round', 'relay'].join('')}-theme`
    localStorage.setItem(legacyKey, 'dark')

    expect(readProductPreference('theme')).toBe('dark')
    expect(localStorage.getItem('veil-theme')).toBe('dark')
    expect(localStorage.getItem(legacyKey)).toBeNull()

    writeProductPreference('theme', 'light')
    expect(readProductPreference('theme')).toBe('light')
  })

  it('migrates previous themes, navigation and display caches before mounting', () => {
    localStorage.setItem('roundrelay-theme', 'oldest')
    localStorage.setItem('meldwork-theme', 'dark')
    localStorage.setItem('meldwork-active-group', 'conversation-1')
    localStorage.setItem('meldwork-agent-display-v1', '[{"kind":"codex","installed":true}]')
    localStorage.setItem('unrelated-preference', 'keep')
    migrateProductPreferences()
    expect(localStorage.getItem('veil-theme')).toBe('dark')
    expect(localStorage.getItem('veil-active-group')).toBe('conversation-1')
    expect(localStorage.getItem('veil-agent-display-v1')).toContain('codex')
    expect(localStorage.getItem('unrelated-preference')).toBe('keep')
    expect(localStorage.getItem('meldwork-theme')).toBeNull()
    migrateProductPreferences()
    expect(localStorage.getItem('veil-active-group')).toBe('conversation-1')
  })

  it('preserves current preferences and leaves old data intact if writing fails', () => {
    localStorage.setItem('veil-theme', 'light')
    localStorage.setItem('meldwork-theme', 'dark')
    migrateProductPreferences()
    expect(localStorage.getItem('veil-theme')).toBe('light')
    const stored = new Map([['meldwork-locale', 'zh']])
    const unavailable = { length: 1, key: () => 'meldwork-locale', getItem: key => stored.get(key) ?? null,
      setItem: () => { throw Error('storage unavailable') }, removeItem: key => stored.delete(key) }
    expect(() => migrateProductPreferences(unavailable)).toThrow('storage unavailable')
    expect(stored.get('meldwork-locale')).toBe('zh')
  })
})
