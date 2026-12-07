import { ref } from 'vue'

const orderRevision = ref(0)

export function groupAgentOrderStorageKey(groupId) {
  return `veil-group-agent-order:${encodeURIComponent(groupId || '')}`
}

export function readGroupAgentOrder(groupId) {
  try {
    const stored = JSON.parse(localStorage.getItem(groupAgentOrderStorageKey(groupId)) || '[]')
    return Array.isArray(stored)
      ? [...new Set(stored.filter(kind => typeof kind === 'string' && kind.length <= 80))]
      : []
  } catch {
    return []
  }
}

export function saveGroupAgentOrder(groupId, kinds) {
  const order = [...new Set((Array.isArray(kinds) ? kinds : [])
    .filter(kind => typeof kind === 'string' && kind.length <= 80))]
  orderRevision.value += 1
  try {
    localStorage.setItem(groupAgentOrderStorageKey(groupId), JSON.stringify(order))
  } catch {
    // Keep the current view usable if local storage is unavailable.
  }
  return order
}

export function orderAgentKinds(kinds, preferredOrder) {
  const values = [...new Set((Array.isArray(kinds) ? kinds : []).filter(Boolean))]
  const rank = new Map((Array.isArray(preferredOrder) ? preferredOrder : [])
    .map((kind, index) => [kind, index]))
  return values.sort((left, right) => (
    (rank.get(left) ?? Number.MAX_SAFE_INTEGER)
      - (rank.get(right) ?? Number.MAX_SAFE_INTEGER)
  ))
}

export function orderAgentKindsForGroup(groupId, kinds) {
  void orderRevision.value
  return orderAgentKinds(kinds, readGroupAgentOrder(groupId))
}
