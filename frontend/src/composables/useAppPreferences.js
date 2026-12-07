import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { publicAsset } from '../catalog.js'
import { locale, setLocale } from '../i18n.js'
import { readProductPreference, writeProductPreference } from '../product-preferences.js'

const THEME_PREFERENCES = new Set(['system', 'light', 'dark'])
// Matches --bg in base-foundation.css for each theme.
const THEME_COLORS = { light: '#f3f6f8', dark: '#181818' }

function initialThemePreference() {
  try {
    const saved = readProductPreference('theme')
    if (THEME_PREFERENCES.has(saved)) return saved
  } catch { /* noop */ }
  return 'system'
}

function initialWallpaperPreference() {
  try {
    const saved = readProductPreference('workspace-wallpaper')
    if (saved === 'true') return true
    if (saved === 'false') return false
  } catch { /* Use the low-intensity wallpaper when storage is unavailable. */ }
  return true
}

function systemTheme() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function useAppPreferences() {
  // 'system' follows the OS appearance; 'light' and 'dark' are explicit.
  // Only an explicit choice by the user is written back, so a first launch
  // keeps following the system instead of freezing whatever it was then.
  const themePreference = ref(initialThemePreference())
  const theme = ref(themePreference.value === 'system' ? systemTheme() : themePreference.value)
  const wallpaperEnabled = ref(initialWallpaperPreference())
  const wallpaperUrl = publicAsset('startup/veil-background.webp')
  let colorSchemeQuery = null
  const productMark = computed(() => publicAsset(
    theme.value === 'dark' ? 'logos/veil-mark-dark.svg' : 'logos/veil-mark.svg',
  ))
  const productWordmark = computed(() => publicAsset(
    theme.value === 'dark' ? 'logos/veil-wordmark-dark.svg' : 'logos/veil-wordmark.svg',
  ))
  const productAppIcon = computed(() => publicAsset('logos/veil-app.png'))

  function applyTheme(value) {
    document.documentElement.dataset.theme = value
    document.documentElement.style.colorScheme = value
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[value] || THEME_COLORS.light)
  }

  function syncSystemTheme() {
    if (themePreference.value === 'system') theme.value = systemTheme()
  }

  function followSystemTheme(enabled) {
    if (enabled && !colorSchemeQuery && typeof matchMedia === 'function') {
      colorSchemeQuery = matchMedia('(prefers-color-scheme: dark)')
      colorSchemeQuery.addEventListener?.('change', syncSystemTheme)
    } else if (!enabled && colorSchemeQuery) {
      colorSchemeQuery.removeEventListener?.('change', syncSystemTheme)
      colorSchemeQuery = null
    }
  }

  function setThemePreference(value) {
    const next = THEME_PREFERENCES.has(value) ? value : 'system'
    themePreference.value = next
    try { writeProductPreference('theme', next) } catch { /* noop */ }
    theme.value = next === 'system' ? systemTheme() : next
  }

  function setWallpaperEnabled(value) {
    wallpaperEnabled.value = Boolean(value)
    try { writeProductPreference('workspace-wallpaper', String(wallpaperEnabled.value)) } catch { /* noop */ }
  }

  function toggleTheme() {
    setThemePreference(theme.value === 'dark' ? 'light' : 'dark')
  }

  function toggleLocale() {
    setLocale(locale.value === 'zh' ? 'en' : 'zh')
  }

  watch(theme, applyTheme, { immediate: true })
  watch(themePreference, value => followSystemTheme(value === 'system'), { immediate: true })
  onBeforeUnmount(() => followSystemTheme(false))

  return {
    applyTheme,
    productAppIcon,
    productMark,
    productWordmark,
    setWallpaperEnabled,
    setThemePreference,
    wallpaperEnabled,
    wallpaperUrl,
    theme,
    themePreference,
    toggleLocale,
    toggleTheme,
  }
}
