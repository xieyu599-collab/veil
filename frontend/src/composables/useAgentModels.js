import { reactive } from 'vue'
import { desktopApi } from '../desktop.js'

const entries = reactive(new Map())
const pending = new Map()
const revisions = new Map()
export const selectableAgentKinds = new Set(['codex', 'claude', 'hermes', 'workbuddy', 'kimi', 'mimo', 'opencode', 'deepseek-harness'])
export const modelQueryKey = query => JSON.stringify([query.groupId || '', query.kind, query.source || ''])

export function useAgentModels() {
  const bridge = desktopApi()?.agentModels || desktopApi()?.consultation?.agentModels
  function entry(query) { return entries.get(modelQueryKey(query)) }
  async function load(query, refresh = false) {
    const key = modelQueryKey(query)
    if (!bridge) return
    if (pending.has(key)) return pending.get(key)
    const before = entries.get(key)
    if (before?.saving) return before
    const revision = revisions.get(key) || 0
    if (!refresh && before && Date.now() - before.loadedAt < (before.error || before.warning ? 15000 : 300000)) return before
    entries.set(key, { ...before, loading: true, models: before?.models || [] })
    const task = bridge.get(refresh ? { ...query, refresh: true } : query).then(value => {
      if ((revisions.get(key) || 0) === revision) entries.set(key, { ...value, loading: false, loadedAt: Date.now(),
        saving: entries.get(key)?.saving || false, saveError: entries.get(key)?.saveError || false })
    }).catch(() => {
      if ((revisions.get(key) || 0) === revision) entries.set(key, { ...entries.get(key), loading: false, error: 'unavailable', models: before?.models || [], loadedAt: Date.now() })
    }).finally(() => { if (pending.get(key) === task) pending.delete(key) })
    pending.set(key, task); return task
  }
  async function save(query, choice) {
    const key = modelQueryKey(query)
    const previous = entries.get(key)
    if (!bridge || previous?.saving) return
    entries.set(key, { models: [], ...previous, saving: true, saveError: false })
    try {
      const result = await bridge.set({ ...query, ...choice })
      // A failed write leaves the pending read valid. Only a successful save
      // supersedes it; detach it so a refresh need not wait for the old source.
      revisions.set(key, (revisions.get(key) || 0) + 1)
      pending.delete(key)
      // Global defaults affect every inherited conversation. Re-read those
      // snapshots lazily instead of starting native processes again.
      if (!query.groupId) {
        for (const [otherKey, value] of entries) {
          if (otherKey !== key && value.kind === query.kind && (query.kind === 'hermes'
            || value.inherited && value.source === (query.source || ''))) {
            revisions.set(otherKey, (revisions.get(otherKey) || 0) + 1)
            pending.delete(otherKey)
            entries.delete(otherKey)
          }
        }
      }
      entries.set(key, { ...result, loading: false, saving: false, loadedAt: Date.now() })
    } catch {
      entries.set(key, { ...entries.get(key), saving: false, saveError: true })
    }
  }
  return { bridge, entry, load, save }
}
