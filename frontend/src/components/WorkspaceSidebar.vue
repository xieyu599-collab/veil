<template>
  <aside
    class="sidebar"
    :class="{ collapsed: sidebarCollapsed }"
    :inert="contentInteractionBlocked ? '' : undefined"
    :aria-hidden="contentInteractionBlocked ? 'true' : undefined"
  >
    <header class="brand-row">
      <button
        class="brand-button"
        :class="{ active: activeView === 'home' }"
        type="button"
        :title="t('nav.home')"
        :aria-label="t('nav.home')"
        :aria-current="activeView === 'home' ? 'page' : undefined"
        @click="goHome"
      >
        <img :src="productMark" alt="" />
        <span>
          <strong>Veil</strong>
          <small>{{ t('app.localWorkspace') }}</small>
        </span>
      </button>
      <button
        class="icon-button sidebar-toggle"
        type="button"
        :title="sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')"
        :aria-label="sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')"
        :aria-expanded="sidebarCollapsed ? 'false' : 'true'"
        @click="sidebarCollapsed = !sidebarCollapsed"
      >
        <ChevronForwardOutline v-if="sidebarCollapsed" />
        <ChevronBackOutline v-else />
      </button>
    </header>

    <button class="new-group-button" type="button" :title="t('nav.newGroup')" @click="openNewGroup">
      <AddOutline />
      <span>{{ t('nav.newGroup') }}</span>
    </button>

    <nav class="conversation-nav" :aria-label="t('nav.conversations')">
      <section class="nav-section">
        <button
          class="nav-heading"
          type="button"
          :title="sidebarAgentsCollapsed ? t('nav.expandAgents') : t('nav.collapseAgents')"
          :aria-expanded="String(!sidebarAgentsCollapsed)"
          aria-controls="sidebar-agent-list"
          @click="sidebarAgentsCollapsed = !sidebarAgentsCollapsed"
        >
          <span>{{ t('nav.sidebarAgents') }}</span>
          <small v-if="discoveringAgents" class="sidebar-checking-indicator" :title="t('agent.checkingQuiet')" :aria-label="t('agent.checkingQuiet')">·</small>
          <small v-if="sidebarAgentsCollapsed" class="nav-heading-count">{{ sidebarAgentCount }}</small>
        </button>
        <div v-if="!sidebarAgentsCollapsed || sidebarCollapsed" id="sidebar-agent-list">
          <div v-if="discoveringAgents && !sidebarAgentGroups.length" class="sidebar-discovery" role="status">
            <span v-for="index in 3" :key="index" class="sidebar-discovery-row" aria-hidden="true"><i /><b /></span>
          </div>
          <div v-for="agentGroup in displayedAgentGroups" :key="agentGroup.id" class="sidebar-agent-location-group">
            <p class="sidebar-agent-location-heading">{{ t(agentGroup.titleKey) }}</p>
            <template v-for="agent in agentGroup.agents" :key="agent.kind">
            <article
              class="sidebar-agent"
              :class="{ unavailable: !agent.ready && !agent.checking && !agent.unknown }"
            >
            <header class="sidebar-agent-header">
              <button
                class="sidebar-agent-main"
                :class="{ active: directGroupsFor(agent.kind).some(isSelectedConversation) }"
                type="button"
                :title="agent.ready ? agent.label : `${agent.label}: ${agentState(agent).label}`"
                :disabled="isDirectCreationPending(agent.kind)"
                :aria-expanded="directGroupsFor(agent.kind).length || folders.foldersFor(agent.kind).length ? String(agentExpanded(agent.kind)) : undefined"
                :aria-controls="directGroupsFor(agent.kind).length || folders.foldersFor(agent.kind).length ? sidebarAgentSessionListId(agent.kind) : undefined"
                @click="handleAgentFolderMain(agent)"
                @click.capture="tearOff.click"
                @pointerdown="tearOff.start($event, agent)"
                @contextmenu="tearOff.context($event, agent)"
                @keydown.shift.f10.prevent="tearOff.context($event, agent)"
              >
                <span class="agent-logo-cloud" :class="{ cloud: agent.cloud }">
                  <img :src="agent.logo" :alt="agent.label" draggable="false" />
                  <CloudOutline v-if="agent.cloud" aria-hidden="true" />
                  <span
                    v-if="agentAwaitingDecision(agent.kind)"
                    class="attention-dot agent-attention-dot"
                    :title="t('humanGate.waiting')"
                  />
                </span>
                <span>
                  <strong>{{ agent.label }}</strong>
                  <small :data-tone="agent.ready ? undefined : agentState(agent).tone">
                    {{ !agent.ready && !agent.checking && !agent.unknown ? agentState(agent).label : directGroupsFor(agent.kind).length
                      ? t('nav.agentSessions', { count: directGroupsFor(agent.kind).length })
                      : t('nav.noAgentSessions') }}
                  </small>
                </span>
              </button>
              <button v-if="folders.enabled" class="sidebar-agent-new folder-create" type="button" :title="t('folders.create')"
                :aria-label="t('folders.create')" @click="folders.open('create', { agentKind: agent.kind }, $event.currentTarget)"><FolderOpenOutline /></button>
              <button
                class="sidebar-agent-new"
                type="button"
                :title="t('nav.newDirect', { agent: agent.label })"
                :aria-label="t('nav.newDirect', { agent: agent.label })"
                :disabled="!agent.ready || isDirectCreationPending(agent.kind)"
                @click="createDirectSession(agent)"
              >
                <AddOutline />
              </button>
            </header>
            <details v-if="!agent.cloud && ['codex', 'claude', 'deepseek-harness'].includes(agent.kind)
              && !sidebarCollapsed && agentExpanded(agent.kind)" class="sidebar-agent-account">
              <summary><WalletOutline aria-hidden="true" /><span>{{ t('nav.accountUsage') }}</span><ChevronForwardOutline class="account-chevron" aria-hidden="true" /></summary>
              <CodexQuota v-if="agent.kind === 'codex'" />
              <AiapiWallet v-if="agent.kind === 'claude'" @open-settings="$emit('open-settings')" />
              <DeepSeekQuota v-if="agent.kind === 'deepseek-harness'" />
            </details>
            <div
              v-if="(directGroupsFor(agent.kind).length || folders.foldersFor(agent.kind).length) && agentExpanded(agent.kind)"
              :id="sidebarAgentSessionListId(agent.kind)"
              class="direct-session-list"
            >
              <template v-for="section in folders.sections(agent.kind, directGroupsFor(agent.kind), visibleDirectGroupsFor(agent.kind))" :key="section.id">
              <div v-if="section.showLabel" class="conversation-folder-heading">
                <button v-if="section.folder" class="conversation-folder-toggle" type="button" :aria-expanded="String(!section.folder.collapsed)"
                  @click="folders.toggle(section.folder)"><ChevronForwardOutline :class="{ expanded: !section.folder.collapsed }" /><FolderOpenOutline /><span>{{ section.folder.name }}</span><small>{{ section.groups.length }}</small></button>
                <span v-else class="conversation-folder-unclassified">{{ t('folders.unclassified') }} <small>{{ section.groups.length }}</small></span>
                <template v-if="section.folder">
                  <button class="direct-session-action folder-rename" type="button" :title="t('folders.rename')" :aria-label="t('folders.rename')"
                    @click="folders.open('rename', { folder: section.folder }, $event.currentTarget)"><PencilOutline /></button>
                  <button class="direct-session-action folder-remove" type="button" :title="t('folders.remove')" :aria-label="t('folders.remove')"
                    @click="folders.open('remove', { folder: section.folder }, $event.currentTarget)"><TrashOutline /></button>
                </template>
              </div>
              <template v-if="!section.folder?.collapsed">
              <div
                v-for="group in section.groups"
                :key="group.id"
                class="direct-session-row"
                :class="{ active: isSelectedConversation(group), 'folder-child': Boolean(section.folder) }"
              >
                <button
                  class="direct-session-open"
                  type="button"
                  :title="t('nav.openDirect', { name: groupName(group) })"
                  :aria-current="isSelectedConversation(group) ? 'page' : undefined"
                  @click.capture="tearOff.click"
                  @pointerdown="tearOff.start($event, agent, group)"
                  @contextmenu="tearOff.context($event, agent, group)"
                  @keydown.shift.f10.prevent="tearOff.context($event, agent, group)"
                  @click="selectGroup(group.id)"
                >
                  <span>{{ groupName(group) }}</span>
                </button>
                <span
                  v-if="isGroupAwaitingDecision(group.id) && !isSelectedConversation(group)"
                  class="attention-mark"
                  role="img"
                  :title="t('humanGate.waiting')"
                  :aria-label="t('humanGate.waiting')"
                >
                  <span class="attention-dot" />
                </span>
                <span
                  v-else-if="isGroupRunning(group.id) && !isSelectedConversation(group)"
                  class="run-mark"
                  :title="t('conversation.runningGeneric')"
                >
                  <span class="run-agent-bars" aria-hidden="true"><i /><i /><i /></span>
                </span>
                <span
                  v-else-if="hasFinishedDirectRun(group.id) && !isSelectedConversation(group)"
                  class="run-finished-mark"
                  :title="t('nav.runFinished')"
                >
                  <CheckmarkCircleOutline />
                </span>
                <span v-else class="direct-session-spacer" />
                <button
                  class="direct-session-action"
                  type="button"
                  :title="t('nav.renameDirect', { name: groupName(group) })"
                  :aria-label="t('nav.renameDirect', { name: groupName(group) })"
                  @click="openConversationRename(group)"
                >
                  <PencilOutline />
                </button>
                <span v-if="!isGroupRunning(group.id) || isSelectedConversation(group)" class="sidebar-delete-control">
                  <button
                    class="direct-session-action danger"
                    type="button"
                    :title="t('nav.deleteDirect', { name: groupName(group) })"
                    :aria-label="t('nav.deleteDirect', { name: groupName(group) })"
                    :disabled="isGroupRunning(group.id)"
                    @click="openSidebarConversationDelete(group, $event)"
                  >
                    <TrashOutline />
                  </button>
                </span>
              </div>
              </template>
              </template>
              <button
                v-if="!folders.foldersFor(agent.kind).length && hasMoreDirectGroups(agent.kind)"
                class="sidebar-more-button"
                type="button"
                :title="t(isDirectSessionListExpanded(agent.kind) ? 'nav.lessDirectSessions' : 'nav.moreDirectSessions', {
                  agent: agent.label,
                  count: remainingDirectGroupsCount(agent.kind),
                })"
                :aria-label="t(isDirectSessionListExpanded(agent.kind) ? 'nav.lessDirectSessions' : 'nav.moreDirectSessions', {
                  agent: agent.label,
                  count: remainingDirectGroupsCount(agent.kind),
                })"
                :aria-expanded="String(isDirectSessionListExpanded(agent.kind))"
                @click="toggleDirectSessionListExpanded(agent.kind)"
              >
                <span>{{ t(isDirectSessionListExpanded(agent.kind) ? 'nav.lessItems' : 'nav.moreItems') }}</span>
              </button>
            </div>
            </article>
            </template>
          </div>
        </div>
        <p v-if="folders.loadError || (!folders.dialog && folders.error)" class="nav-empty" role="alert">{{ folders.loadError || folders.error }}</p>
        <p v-if="!displayedAgentGroups.length && !sidebarAgentsCollapsed && !discoveringAgents" class="nav-empty">{{ t('nav.noSidebarAgents') }}</p>
      </section>

      <section class="nav-section group-nav-section">
        <button
          class="nav-heading"
          type="button"
          :title="sidebarGroupsCollapsed ? t('nav.expandGroups') : t('nav.collapseGroups')"
          :aria-expanded="String(!sidebarGroupsCollapsed)"
          aria-controls="sidebar-group-list"
          @click="sidebarGroupsCollapsed = !sidebarGroupsCollapsed"
        >
          <span>{{ t('nav.groups') }}</span>
          <small v-if="sidebarGroupsCollapsed" class="nav-heading-count">{{ groupGroups.length }}</small>
        </button>
        <div v-if="!sidebarGroupsCollapsed" id="sidebar-group-list">
          <div v-if="groupGroups.length" class="group-conversation-list">
            <div
              v-for="group in visibleGroupGroups"
              :key="group.id"
              class="group-conversation-row"
              :class="{ active: isSelectedConversation(group) }"
            >
              <button
                class="conversation-link"
                type="button"
                :title="t('nav.openGroup', { name: groupName(group) })"
                :aria-current="isSelectedConversation(group) ? 'page' : undefined"
                @click="selectGroup(group.id)"
              >
                <span class="group-avatar stack" :aria-label="groupAgentSummary(group)">
                  <img v-for="kind in group.agentKinds.slice(0, 3)" :key="kind" :src="agentLogo(kind, theme)" alt="" />
                </span>
                <span>{{ groupName(group) }}</span>
                <span
                  v-if="isGroupAwaitingDecision(group.id) && !isSelectedConversation(group)"
                  class="attention-mark"
                  role="img"
                  :title="t('humanGate.waiting')"
                  :aria-label="t('humanGate.waiting')"
                >
                  <span class="attention-dot" />
                </span>
                <span
                  v-else-if="isGroupRunning(group.id) && !isSelectedConversation(group)"
                  class="run-mark"
                  :title="t('conversation.runningGeneric')"
                >
                  <span class="run-agent-bars" aria-hidden="true"><i /><i /><i /></span>
                </span>
                <span
                  v-else-if="hasFinishedDirectRun(group.id) && !isSelectedConversation(group)"
                  class="run-finished-mark"
                  role="img"
                  :title="t('nav.runFinished')"
                  :aria-label="t('nav.runFinished')"
                >
                  <CheckmarkCircleOutline aria-hidden="true" />
                </span>
              </button>
              <span class="group-conversation-actions">
                <button
                  class="direct-session-action"
                  type="button"
                  :title="t('nav.renameGroup', { name: groupName(group) })"
                  :aria-label="t('nav.renameGroup', { name: groupName(group) })"
                  @click="openConversationRename(group)"
                >
                  <PencilOutline />
                </button>
                <span class="sidebar-delete-control">
                  <button
                    class="direct-session-action danger"
                    type="button"
                    :title="t('nav.deleteGroup', { name: groupName(group) })"
                    :aria-label="t('nav.deleteGroup', { name: groupName(group) })"
                    :disabled="isGroupRunning(group.id)"
                    @click="openSidebarConversationDelete(group, $event)"
                  >
                    <TrashOutline />
                  </button>
                </span>
              </span>
            </div>
            <button
              v-if="hasMoreGroupGroups"
              class="sidebar-more-button"
              type="button"
              :title="t(groupSessionListExpanded ? 'nav.lessGroups' : 'nav.moreGroups', {
                count: remainingGroupGroupsCount,
              })"
              :aria-label="t(groupSessionListExpanded ? 'nav.lessGroups' : 'nav.moreGroups', {
                count: remainingGroupGroupsCount,
              })"
              :aria-expanded="String(groupSessionListExpanded)"
              @click="toggleGroupSessionListExpanded"
            >
              <span>{{ t(groupSessionListExpanded ? 'nav.lessItems' : 'nav.moreItems') }}</span>
            </button>
          </div>
          <p v-else class="nav-empty">{{ t('nav.noGroups') }}</p>
        </div>
      </section>
    </nav>

    <div class="sidebar-utilities">
    <div v-if="sidebarCollapsed" class="collapsed-group-switcher">
      <button
        ref="collapsedGroupMenuButton"
        class="icon-button collapsed-group-switcher-button"
        :class="{ active: collapsedGroupMenuOpen }"
        type="button"
        :title="t('nav.switchGroup')"
        :aria-label="t('nav.switchGroup')"
        :aria-expanded="String(collapsedGroupMenuOpen)"
        aria-haspopup="dialog"
        aria-controls="collapsed-group-menu"
        @click="toggleCollapsedGroupMenu"
      >
        <ChatbubblesOutline />
        <span
          v-if="groupGroups.some(group => isGroupAwaitingDecision(group.id))"
          class="attention-dot collapsed-group-attention"
          aria-hidden="true"
        />
      </button>
    </div>
    <button
      class="sidebar-settings-entry"
      :class="{ active: activeView === 'settings' }"
      type="button"
      :title="t('nav.settings')"
      :aria-label="t('nav.settings')"
      :aria-current="activeView === 'settings' ? 'page' : undefined"
      @click="$emit('open-settings')"
    >
      <SettingsOutline aria-hidden="true" />
      <span>{{ t('nav.settings') }}</span>
    </button>
    </div>

  </aside>

  <Teleport to="body">
    <div v-if="tearPreview" :ref="tearOff.setPreviewElement" class="agent-consultation-preview" aria-hidden="true">
      <header><img :src="tearPreview.agent.logo" alt="" /><strong>{{ tearPreview.title || tearPreview.agent.label }}</strong></header>
      <span>{{ t(tearPreview.pending ? 'consultation.loading' : tearPreview.groupId ? 'consultation.sessionDropHint' : 'consultation.dropHint') }}</span><i /><i />
    </div>
    <section v-if="tearMenu && nativeOverlayReady" ref="nativeAgentMenu" class="agent-consultation-menu" :style="tearOff.menuStyle.value" :aria-label="t(tearMenu.groupId ? 'consultation.openSession' : 'consultation.open')">
      <button type="button" @click="tearOff.openMenuAgent"><OpenOutline aria-hidden="true" />{{ t(tearMenu.groupId ? 'consultation.openSession' : 'consultation.open') }}</button>
      <button v-if="folders.enabled && tearMenu.groupId" type="button" @click="openFolderMove"><FolderOpenOutline aria-hidden="true" />{{ t('folders.move') }}</button>
    </section>
  </Teleport>
  <ConversationFolderDialog v-if="folders.dialog && nativeOverlayReady" :manager="folders" :t="t" />

  <Teleport to="body">
    <section
      v-if="collapsedGroupMenuOpen && nativeOverlayReady"
      id="collapsed-group-menu"
      ref="collapsedGroupMenu"
      class="collapsed-group-menu"
      role="dialog"
      :aria-label="t('nav.switchGroup')"
      :style="collapsedGroupMenuStyle"
    >
      <header class="collapsed-group-menu-header">
        <span class="collapsed-group-menu-icon"><PeopleOutline /></span>
        <span>
          <strong>{{ t('nav.groups') }}</strong>
          <small>{{ t('nav.groupCount', { count: groupGroups.length }) }}</small>
        </span>
      </header>
      <div v-if="groupGroups.length" class="collapsed-group-menu-list">
        <button
          v-for="group in groupGroups"
          :key="group.id"
          class="collapsed-group-option"
          :class="{ active: activeView === 'conversation' && selectedGroupId === group.id }"
          type="button"
          :title="t('nav.openGroup', { name: groupName(group) })"
          :aria-current="activeView === 'conversation' && selectedGroupId === group.id ? 'page' : undefined"
          @click="selectGroup(group.id)"
        >
          <span class="group-avatar stack" :aria-label="groupAgentSummary(group)">
            <img v-for="kind in group.agentKinds.slice(0, 3)" :key="kind" :src="agentLogo(kind, theme)" alt="" />
          </span>
          <span class="collapsed-group-option-main">
            <strong>{{ groupName(group) }}</strong>
            <small>{{ groupAgentSummary(group) }}</small>
          </span>
          <span class="collapsed-group-option-state">
            <span
              v-if="isGroupAwaitingDecision(group.id) && !isSelectedConversation(group)"
              class="attention-mark"
              role="img"
              :title="t('humanGate.waiting')"
              :aria-label="t('humanGate.waiting')"
            >
              <span class="attention-dot" />
            </span>
            <span
              v-else-if="isGroupRunning(group.id) && !isSelectedConversation(group)"
              class="run-mark"
              :title="t('conversation.runningGeneric')"
            >
              <span class="run-agent-bars" aria-hidden="true"><i /><i /><i /></span>
            </span>
            <span
              v-else-if="hasFinishedDirectRun(group.id) && !isSelectedConversation(group)"
              class="run-finished-mark"
              role="img"
              :title="t('nav.runFinished')"
              :aria-label="t('nav.runFinished')"
            >
              <CheckmarkCircleOutline aria-hidden="true" />
            </span>
            <CheckmarkCircleOutline v-else-if="isSelectedConversation(group)" aria-hidden="true" />
            <time v-else>{{ formatNavTime(group.updatedAt || group.createdAt) }}</time>
          </span>
        </button>
      </div>
      <p v-else class="collapsed-group-menu-empty">{{ t('nav.noGroups') }}</p>
    </section>
  </Teleport>

  <Teleport to="body">
    <span
      v-if="sidebarDeleteGroup && nativeOverlayReady"
      ref="sidebarDeletePopover"
      class="settings-delete-popover sidebar-delete-popover"
      role="dialog"
      aria-modal="false"
      :style="sidebarDeletePopoverStyle"
      :aria-labelledby="`sidebar-delete-title-${sidebarDeleteGroup.id}`"
      @keydown.esc.stop.prevent="dismissSidebarDeleteConfirmation"
      @keydown.tab="cycleDeleteFocus"
    >
      <strong :id="`sidebar-delete-title-${sidebarDeleteGroup.id}`">{{ t('settings.deletePrompt') }}</strong>
      <p>{{ t('settings.deleteHint') }}</p>
      <span class="settings-delete-actions">
        <button class="secondary-button compact" type="button" :disabled="saving" @click="dismissSidebarDeleteConfirmation">
          {{ t('common.cancel') }}
        </button>
        <button class="danger-button" type="button" :disabled="saving" @click="deleteSidebarConversation(sidebarDeleteGroup)">
          {{ t('settings.deleteConfirm') }}
        </button>
      </span>
    </span>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, unref, watch } from 'vue'
import {
  AddOutline,
  ChatbubblesOutline,
  CheckmarkCircleOutline,
  ChevronBackOutline,
  ChevronForwardOutline,
  CloudOutline,
  PencilOutline,
  PeopleOutline,
  SettingsOutline,
  TrashOutline,
  WalletOutline,
  OpenOutline,
  FolderOpenOutline,
} from '@vicons/ionicons5'
import { agentLogo } from '../catalog.js'
import { useAgentTearOff } from '../composables/useAgentTearOff.js'
import { useConversationFolders } from '../composables/useConversationFolders.js'
import ConversationFolderDialog from './ConversationFolderDialog.vue'
import CodexQuota from './CodexQuota.vue'
import DeepSeekQuota from './DeepSeekQuota.vue'
import AiapiWallet from './AiapiWallet.vue'

const props = defineProps({
  controller: { type: Object, required: true },
})
const emit = defineEmits(['open-settings', 'consult', 'native-overlay'])
const tearOff = useAgentTearOff(request => new Promise(resolve => emit('consult', request, resolve)))

const {
  activeView,
  agentState,
  collapsedGroupMenu,
  collapsedGroupMenuButton,
  collapsedGroupMenuOpen,
  collapsedGroupMenuStyle,
  contentInteractionBlocked,
  createDirectSession,
  deleteSidebarConversation,
  directGroupsFor,
  discoveringAgents,
  dismissSidebarDeleteConfirmation,
  formatNavTime,
  goHome,
  groupAgentSummary,
  groupGroups,
  groupName,
  groupSessionListExpanded,
  handleSidebarAgentMain,
  hasFinishedDirectRun,
  hasMoreDirectGroups,
  hasMoreGroupGroups,
  isDirectCreationPending,
  isDirectSessionListExpanded,
  isGroupAwaitingDecision,
  isGroupRunning,
  isSidebarAgentExpanded,
  openConversationRename,
  openNewGroup,
  openSidebarConversationDelete,
  productMark,
  remainingDirectGroupsCount,
  remainingGroupGroupsCount,
  saving,
  selectGroup,
  selectedGroupId,
  sidebarAgentSessionListId,
  sidebarAgentGroups,
  sidebarAgentsCollapsed,
  sidebarGroupsCollapsed,
  sidebarCollapsed,
  sidebarDeleteGroup,
  sidebarDeletePopoverStyle,
  nativeOverlayReady,
  t,
  theme,
  toggleCollapsedGroupMenu,
  toggleDirectSessionListExpanded,
  toggleGroupSessionListExpanded,
  visibleDirectGroupsFor,
  visibleGroupGroups,
} = props.controller

const { preview: tearPreview, menu: tearMenu } = tearOff
const folders = useConversationFolders({ selectedGroupId })
const emptyFolderAgents = ref(new Map())
function agentExpanded(kind) { return !directGroupsFor(kind).length && emptyFolderAgents.value.has(kind) ? emptyFolderAgents.value.get(kind) : isSidebarAgentExpanded(kind) }
function handleAgentFolderMain(agent) {
  if (directGroupsFor(agent.kind).length || !folders.foldersFor(agent.kind).length || unref(sidebarCollapsed)) return handleSidebarAgentMain(agent)
  const next = new Map(emptyFolderAgents.value)
  next.set(agent.kind, !agentExpanded(agent.kind))
  emptyFolderAgents.value = next
}
function openFolderMove() {
  const menu = tearMenu.value
  if (!menu?.groupId) return
  folders.open('move', { groupId: menu.groupId, agentKind: menu.agent.kind }, menu.target)
  tearOff.closeMenu()
}
const sidebarDeletePopover = ref(null)
const nativeAgentMenu = ref(null)
watch(() => Boolean(tearMenu.value || folders.dialog), value => emit('native-overlay', value), { flush: 'sync' })
watch(() => [unref(collapsedGroupMenuOpen), unref(nativeOverlayReady)], async ([open, visible]) => {
  if (!open || !visible) return
  await nextTick()
  const menu = unref(collapsedGroupMenu)
  ;(menu?.querySelector('[aria-current="page"]') || menu?.querySelector('button'))?.focus({ preventScroll: true })
}, { flush: 'post' })
watch(() => [tearMenu.value, unref(nativeOverlayReady)], async ([menu, visible]) => {
  if (!menu || !visible) return
  await nextTick()
  nativeAgentMenu.value?.querySelector('button')?.focus({ preventScroll: true })
}, { flush: 'post' })

function boundDeletePopover() {
  const element = sidebarDeletePopover.value
  if (!element) return
  Object.assign(element.style, unref(sidebarDeletePopoverStyle))
  const rect = element.getBoundingClientRect(), gutter = 12
  const left = Math.max(gutter, Math.min(rect.left, window.innerWidth - rect.width - gutter))
  const top = Math.max(gutter, Math.min(rect.top, window.innerHeight - rect.height - gutter))
  element.style.left = `${parseFloat(element.style.left) + left - rect.left}px`
  element.style.top = `${parseFloat(element.style.top) + top - rect.top}px`
}
watch(() => [unref(sidebarDeleteGroup)?.id, unref(nativeOverlayReady)], async ([id, visible]) => {
  if (!id || !visible) return
  await nextTick()
  boundDeletePopover()
  sidebarDeletePopover.value?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
}, { flush: 'post' })
function cycleDeleteFocus(event) {
  const buttons = [...(sidebarDeletePopover.value?.querySelectorAll('button:not(:disabled)') || [])]
  if (!buttons.length) return
  event.preventDefault()
  const index = buttons.indexOf(document.activeElement)
  buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus({ preventScroll: true })
}
onMounted(() => window.addEventListener('resize', boundDeletePopover))
onBeforeUnmount(() => { window.removeEventListener('resize', boundDeletePopover); emit('native-overlay', false) })

function isSelectedConversation(group) {
  return unref(activeView) === 'conversation' && unref(selectedGroupId) === group.id
}

const displayedAgentGroups = computed(() => unref(sidebarAgentGroups))
const sidebarAgentCount = computed(() => (
  displayedAgentGroups.value.reduce((total, group) => total + group.agents.length, 0)
))

function agentAwaitingDecision(kind) {
  return directGroupsFor(kind).some(group => isGroupAwaitingDecision(group.id))
}
</script>
