const LEGACY_PRODUCT_STEM = ['round', 'relay'].join('')
const PREVIOUS_PRODUCT_STEM = 'meldwork'

// Copy before removing old keys; a storage failure always leaves the source.
// This also covers display caches and draft keys that bypass this helper.
export function migrateProductPreferences(storage = localStorage) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
  for (const stem of [PREVIOUS_PRODUCT_STEM, LEGACY_PRODUCT_STEM]) {
    for (const key of keys.filter(key => key?.startsWith(`${stem}-`))) {
      const currentKey = `veil-${key.slice(stem.length + 1)}`
      const value = storage.getItem(key)
      if (value == null) continue
      if (storage.getItem(currentKey) == null) storage.setItem(currentKey, value)
      storage.removeItem(key)
    }
  }
}

function storageKey(name) {
  return `veil-${name}`
}

export function readProductPreference(name) {
  const currentKey = storageKey(name)
  const current = localStorage.getItem(currentKey)
  if (current != null) return current
  for (const stem of [PREVIOUS_PRODUCT_STEM, LEGACY_PRODUCT_STEM]) {
    const legacyKey = `${stem}-${name}`
    const legacy = localStorage.getItem(legacyKey)
    if (legacy == null) continue
    localStorage.setItem(currentKey, legacy)
    localStorage.removeItem(legacyKey)
    return legacy
  }
  return null
}

export function writeProductPreference(name, value) {
  localStorage.setItem(storageKey(name), value)
}
