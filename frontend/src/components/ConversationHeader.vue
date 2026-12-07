<template>
  <header class="conversation-header" :class="{ 'editing-title': inlineTitleEditing }">
    <div class="conversation-identity">
      <div v-if="activeGroup.conversationType === 'direct'" class="conversation-avatar single">
        <img :src="agentLogo(activeGroup.directAgentKind, theme)" alt="" />
      </div>
      <div v-else class="conversation-avatar stack">
        <img
          v-for="kind in activeGroup.agentKinds.slice(0, 3)"
          :key="kind"
          :src="agentLogo(kind, theme)"
          alt=""
        />
      </div>
      <div ref="titleBlock" class="conversation-title-block" tabindex="-1">
        <form v-if="inlineTitleEditing" class="inline-title-form" @submit.prevent="saveInlineTitle">
          <input
            ref="titleInput"
            v-model="inlineTitleDraft"
            :aria-label="t('settings.conversationName')"
            :placeholder="groupName(activeGroup)"
            :disabled="saving"
            maxlength="60"
            @keydown.esc.stop.prevent="cancelInlineTitleEdit"
          />
          <button
            type="submit"
            :title="t('common.save')"
            :aria-label="t('common.save')"
            :disabled="saving"
          >
            <CheckmarkCircleOutline />
          </button>
          <button
            type="button"
            :title="t('common.cancel')"
            :aria-label="t('common.cancel')"
            :disabled="saving"
            @click="cancelInlineTitleEdit"
          >
            <CloseOutline />
          </button>
        </form>
        <h1 v-else>
          <button
            ref="titleButton"
            class="conversation-title-button"
            type="button"
            :title="t('conversation.renameTitle')"
            :aria-label="t('conversation.renameTitle')"
            :disabled="saving"
            @click="beginInlineTitleEdit"
          >
            <span>{{ groupName(activeGroup) }}</span>
            <PencilOutline />
          </button>
        </h1>
        <div class="conversation-capabilities">
          <span class="conversation-permission">{{ conversationPermissionLabel(activeGroup) }}</span>
          <span v-if="harnessMode === 'chat'">{{ t('harnessNative.unifiedChat') }}</span>
          <span v-if="activeGroup.conversationType !== 'direct'">{{ t('conversation.members', { count: activeGroup.agentKinds.length }) }}</span>
          <details v-if="activeDirectAgent" :key="activeGroup.id" class="conversation-session-details" @keydown.esc.stop.prevent="closeDetails">
            <summary>{{ t('conversation.sessionDetails') }}<ChevronDownOutline aria-hidden="true" /></summary>
            <div class="conversation-session-facts">
              <span v-if="activeDirectAgent.ready">{{ agentSkillLabel(activeDirectAgent.kind) }}</span>
              <span>{{ agentImageLabel(activeDirectAgent) }}</span>
            </div>
          </details>
        </div>
      </div>
    </div>
    <div class="conversation-header-actions">
      <button v-if="harnessMode" class="secondary-button compact harness-view-toggle" type="button" :disabled="harnessBusy"
        :aria-pressed="String(harnessMode === 'native')" @click="emit('harness-mode', harnessMode === 'native' ? 'chat' : 'native')">
        {{ t(harnessMode === 'native' ? 'harnessNative.unifiedChat' : 'harnessNative.nativeWorkspace') }}
      </button>
      <button
        class="workspace-chip"
        type="button"
        :title="activeGroup.workdir"
        @click="openGroupSettings"
      >
        <FolderOpenOutline />
        <span>{{ compactPath(activeGroup.workdir) }}</span>
      </button>
      <button
        class="icon-button"
        type="button"
        :title="t('conversation.settings')"
        :aria-label="t('conversation.settings')"
        @click="openGroupSettings"
      >
        <OptionsOutline />
      </button>
    </div>
  </header>
</template>

<script setup>
import { ref } from 'vue'
import {
  CheckmarkCircleOutline,
  ChevronDownOutline,
  CloseOutline,
  FolderOpenOutline,
  PencilOutline,
  OptionsOutline,
} from '@vicons/ionicons5'
import { agentLogo } from '../catalog.js'

const props = defineProps({
  controller: { type: Object, required: true },
  harnessMode: { type: String, default: '' },
  harnessBusy: Boolean,
})
const emit = defineEmits(['harness-mode'])

const {
  activeDirectAgent,
  activeGroup,
  agentImageLabel,
  agentSkillLabel,
  beginInlineTitleEdit,
  cancelInlineTitleEdit,
  compactPath,
  conversationPermissionLabel,
  groupName,
  inlineTitleDraft,
  inlineTitleEditing,
  openGroupSettings,
  saveInlineTitle,
  saving,
  t,
  theme,
} = props.controller

const titleBlock = ref(null)
const titleInput = ref(null)
const titleButton = ref(null)
function closeDetails(event) {
  event.currentTarget.open = false
  event.currentTarget.querySelector('summary')?.focus()
}
function focusTitleBlock() {
  titleBlock.value?.focus?.()
}

function focusTitleInput() {
  titleInput.value?.focus?.()
  titleInput.value?.select?.()
}

function focusTitleButton() {
  titleButton.value?.focus?.()
}

defineExpose({
  focusTitleBlock,
  focusTitleButton,
  focusTitleInput,
})
</script>
