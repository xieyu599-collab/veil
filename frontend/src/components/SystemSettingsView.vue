<template>
  <section class="system-settings-page" :class="{ 'server-workspace-page': systemSettingsSection === 'servers' }" :aria-label="t('systemSettings.title')">
    <div class="system-settings-body">
      <nav class="settings-tabs" role="tablist" :aria-label="t('systemSettings.title')">
        <button
          type="button"
          role="tab"
          :aria-selected="systemSettingsSection === 'agents'"
          :class="{ active: systemSettingsSection === 'agents' }"
          @click="selectSystemSettingsSection('agents')"
        >
          <TerminalOutline />
          {{ t('systemSettings.agents') }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="systemSettingsSection === 'servers'"
          :class="{ active: systemSettingsSection === 'servers' }"
          @click="selectSystemSettingsSection('servers')"
        >
          <TerminalOutline />
          {{ t('terminal.servers') }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="systemSettingsSection === 'general'"
          :class="{ active: systemSettingsSection === 'general' }"
          @click="selectSystemSettingsSection('general')"
        >
          <OptionsOutline />
          {{ t('systemSettings.general') }}
        </button>
      </nav>

      <AgentSettingsPanel
        v-if="systemSettingsSection === 'agents'"
        :agent-catalog-groups="agentCatalogGroups"
        :agent-description="agentDescription"
        :agent-image-label="agentImageLabel"
        :agent-skill-label="agentSkillLabel"
        :agent-state="agentState"
        :agent-state-note="agentStateNote"
        :focused-agent-kind="focusedAgentKind"
        :install-confirm-kind="installConfirmKind"
        :installed-count="installedCount"
        :installer-busy="installerBusy"
        :installer-phase-label="installerPhaseLabel"
        :installer-state="installerState"
        :is-direct-creation-pending="isDirectCreationPending"
        :ready-count="readyCount"
        :refreshing="refreshing"
        @cancel-install="cancelInstall"
        @open-agent-detail="openAgentDetail"
        @open-direct="openDirect"
        @refresh-agents="refreshAgents"
        @request-install="requestInstall"
      />

      <SharedSshSettings
        v-else-if="systemSettingsSection === 'servers'"
      />


      <GeneralSettingsPanel
        v-else-if="systemSettingsSection === 'general'"
        :set-wallpaper-enabled="setWallpaperEnabled"
        :set-theme-preference="setThemePreference"
        :theme-preference="themePreference"
        :wallpaper-enabled="wallpaperEnabled"
      />
    </div>
  </section>
</template>

<script setup>
import { OptionsOutline, TerminalOutline } from '@vicons/ionicons5'
import AgentSettingsPanel from './AgentSettingsPanel.vue'
import GeneralSettingsPanel from './GeneralSettingsPanel.vue'
import SharedSshSettings from './SharedSshSettings.vue'

const props = defineProps({
  controller: { type: Object, required: true },
})

const {
  agentCatalogGroups,
  agentDescription,
  agentImageLabel,
  agentSkillLabel,
  agentState,
  agentStateNote,
  cancelInstall,
  focusedAgentKind,
  installConfirmKind,
  installedCount,
  installerBusy,
  installerPhaseLabel,
  installerState,
  isDirectCreationPending,
  openAgentDetail,
  openDirect,
  readyCount,
  refreshAgents,
  refreshing,
  requestInstall,
  selectSystemSettingsSection,
  setWallpaperEnabled,
  setThemePreference,
  systemSettingsSection,
  t,
  themePreference,
  wallpaperEnabled,
} = props.controller
</script>
