export const PERMISSION_MODES = ['read-only', 'workspace-write', 'full-access']
export function supportsFullAccess(group, kind) {
  return kind === 'codex' || kind === 'claude' || (kind === 'deepseek-harness' && Boolean(group.harnessSessionId))
}
export function permissionModeFor(group, kind) {
  if (!group?.allowWrite) return 'read-only'
  const selected = group.agentPermissionModes?.[kind]
  if (selected === 'read-only') return selected
  if (selected === 'workspace-write') return selected
  if (selected === 'full-access' && supportsFullAccess(group, kind)) return selected
  if (kind === 'codex' && group.codexFullAccess) return 'full-access'
  return 'workspace-write'
}
export function normalizePermissionModes(value, group, strict = false) {
  if (value == null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw Error('LOCAL_PERMISSION_INVALID')
    return {}
  }
  const result = {}
  for (const [kind, mode] of Object.entries(value)) {
    if (!group.agentKinds?.includes(kind) || !PERMISSION_MODES.includes(mode)
        || (mode === 'full-access' && !supportsFullAccess(group, kind))) {
      if (strict) throw Error('LOCAL_PERMISSION_INVALID')
      continue
    }
    result[kind] = mode
  }
  return result
}
