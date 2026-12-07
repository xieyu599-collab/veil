function normalizedSection(section) {
  if (section === 'servers') return 'servers'
  if (section === 'general') return 'general'
  return 'agents'
}

export function useSystemSettingsNavigation({
  activeView,
  closeModal,
  focusedAgentKind,
  formError,
  installConfirmKind,
  modal,
  saving,
  systemSettingsSection,
}) {
  function openAgentManager(kind = '') {
    openSystemSettings('agents', kind)
  }

  function openSystemSettings(section = 'agents', kind = '') {
    if (saving.value) return
    if (modal.value) closeModal()
    activeView.value = 'settings'
    systemSettingsSection.value = normalizedSection(section)
    focusedAgentKind.value = systemSettingsSection.value === 'agents' ? kind : ''
    installConfirmKind.value = ''
    formError.value = ''
  }

  function selectSystemSettingsSection(section) {
    if (section === systemSettingsSection.value) return
    systemSettingsSection.value = normalizedSection(section)
    formError.value = ''
  }

  return {
    openAgentManager,
    openSystemSettings,
    selectSystemSettingsSection,
  }
}
