<template>
  <div ref="messageListRoot" class="message-list-rows">
        <article
          v-for="(message, messageIndex) in messages"
          :key="message.id"
          v-memo="messageRenderDependencies(message)"
          :id="message.role === 'user' && userIdPrefix ? `${userIdPrefix}-${messageElementId(message.id)}` : messageElementId(message.id)"
          :data-message-id="message.id"
          class="message-row"
          :style="messageRowStyle(message)"
          :data-agent-kind="message.agentKind && (message.role === 'agent' || responseVersionRootId(message))
            ? message.agentKind
            : undefined"
          :class="[
            message.role,
            {
              'message-row-placeholder': !isMessageRendered(message.id),
              'direct-message': activeGroup.conversationType === 'direct',
              'group-message': activeGroup.conversationType !== 'direct',
              'topic-root': activeGroup.conversationType !== 'direct' && isTopicRoot(message),
              'topic-reply': activeGroup.conversationType !== 'direct' && Boolean(messageThreadRootId(message)),
              'active-topic': isActiveRunTopic(message),
              'agent-reply-collapsed': message.role === 'agent' && !isAgentReplyExpanded(message),
              copied: isMessageCopied(message.id),
            },
          ]"
        >
          <template v-if="isMessageRendered(message.id)">
          <template v-if="message.role === 'system'">
            <div class="system-message-stack">
                  <ConversationResponseStatus v-if="isAgentTerminalMessage(message)" :message="message" />
              <div class="system-message">
                <span
                  v-if="isAgentFailureMessage(message) && message.agentKind"
                  class="system-message-agent-avatar-wrap"
                  :class="{ cloud: isCloudAgentKind(message.agentKind) }"
                >
                  <img
                    class="system-message-agent-avatar"
                    :src="agentLogo(message.agentKind, theme)"
                    :alt="agentLabel(message.agentKind)"
                  />
                  <CloudOutline v-if="isCloudAgentKind(message.agentKind)" aria-hidden="true" />
                </span>
                <WarningOutline v-else />
                <span>
                  <span>{{ translateSystemMessage(message) }}</span>
                  <MarkdownMessage
                    v-if="terminalSystemConclusion(message)"
                    :content="terminalSystemConclusion(message)"
                    :defer-until-visible="messageIndex < messages.length - 20"
                  />
                </span>
                <button
                  v-if="message.agentKind && messageHasTrace(message)
                    && (activeGroup.conversationType !== 'direct' || !completedExecutionEvents(messageTraceEvents(message)).length)"
                  class="message-trace-button"
                  type="button"
                  :data-trace-agent-run-id="messageAgentRunId(message) || undefined"
                  :title="t('trace.viewProcess')"
                  :aria-label="t('trace.viewProcess')"
                  @click.stop="openTraceForMessage(message, $event.currentTarget)"
                >
                  <TerminalOutline />
                </button>
                <button
                  v-if="isDismissibleSystemWarning(message)"
                  class="message-dismiss-button"
                  type="button"
                  :title="t('common.dismiss')"
                  :aria-label="t('common.dismiss')"
                  @click="dismissSystemMessage(message.id)"
                >
                  <CloseOutline />
                </button>
                <div
                  v-if="responseVersionInfo(message).total > 1"
                  class="response-version-controls"
                  :aria-label="t('conversation.responseVersions')"
                >
                  <button
                    type="button"
                    :disabled="!responseVersionInfo(message).hasPrevious"
                    :data-tooltip="t('conversation.previousResponseVersion')"
                    :title="t('conversation.previousResponseVersion')"
                    :aria-label="t('conversation.previousResponseVersion')"
                    @click.stop="selectResponseVersion(message, -1)"
                  >
                    <ChevronBackOutline />
                  </button>
                  <span aria-live="polite">
                    {{ t('conversation.responseVersion', responseVersionInfo(message)) }}
                  </span>
                  <button
                    type="button"
                    :disabled="!responseVersionInfo(message).hasNext"
                    :data-tooltip="t('conversation.nextResponseVersion')"
                    :title="t('conversation.nextResponseVersion')"
                    :aria-label="t('conversation.nextResponseVersion')"
                    @click.stop="selectResponseVersion(message, 1)"
                  >
                    <ChevronForwardOutline />
                  </button>
                </div>
              </div>
              <ConversationChangeSummary
                v-if="message.agentKind && message.trace?.context?.outcomeRefs?.artifactIds?.length"
                :api="localArtifactsApi"
                :group-id="activeGroup?.id || ''"
                :message="message"
                :allow-revert="activeGroup.allowWrite && !activeRun"
              />
              <ConversationHarnessTimeline v-if="message.agentKind === 'deepseek-harness' && messageHasTrace(message)"
                :events="messageWorkstreamEvents(message)" :status="messageTraceStatus(message)" />
              <ConversationWorklog
                v-else-if="message.agentKind && messageHasTrace(message)
                  && (completedExecutionEvents(messageTraceEvents(message)).length || isDirectTraceOpen(message))"
                system
                :events="messageTraceEvents(message)"
                :summary="messageTraceSummary(message)"
                :status="messageTraceStatus(message)"
                :open="isDirectTraceOpen(message)"
                :type-label="traceEventTypeLabel"
                :event-title="traceEventTitle"
                :status-label="runStatusLabel"
                @toggle="syncDirectTraceDisclosure(message, $event)"
              />
            </div>
          </template>
          <template v-else>
            <span
              v-if="message.role === 'agent' && activeGroup.conversationType !== 'direct' && !userIdPrefix"
              class="message-avatar-wrap"
              :class="{ cloud: isCloudAgentKind(message.agentKind) }"
            >
              <img
                class="message-avatar"
                :src="agentLogo(message.agentKind, theme)"
                :alt="agentLabel(message.agentKind)"
              />
              <CloudOutline v-if="isCloudAgentKind(message.agentKind)" aria-hidden="true" />
            </span>
            <div class="message-body" :class="{ 'has-topic-replies': isTopicRoot(message) }">
              <div v-if="message.role === 'user' || (activeGroup.conversationType !== 'direct' && !userIdPrefix)" class="message-meta" :class="{
                'user-message-meta': message.role === 'user',
                'quiet-message-meta': message.role === 'user' || activeGroup.conversationType === 'direct' || Boolean(userIdPrefix),
              }">
                <strong v-if="message.role === 'agent' && activeGroup.conversationType !== 'direct' && !userIdPrefix">{{ agentLabel(message.agentKind) }}</strong>
                <span
                  v-if="message.role === 'user'
                    && activeGroup.conversationType !== 'direct'
                    && messageTargetKinds(message).length"
                  class="message-target-list"
                  :aria-label="t('composer.mentionedAgents')"
                >
                  <span
                    v-for="kind in messageTargetKinds(message)"
                    :key="kind"
                    class="message-target-avatar"
                    :title="agentLabel(kind)"
                    :aria-label="agentLabel(kind)"
                  >
                    <img :src="agentLogo(kind, theme)" alt="" />
                  </span>
                </span>
                <div v-if="message.role === 'user'" class="message-meta-actions">
                  <time :datetime="message.createdAt">{{ formatTime(message.createdAt) }}</time>
                  <button
                    v-if="message.role === 'user' && message.content"
                    class="message-copy-button"
                    type="button"
                    :data-tooltip="isMessageCopied(message.id) ? t('conversation.copied') : t('conversation.copyMessage')"
                    :aria-label="isMessageCopied(message.id) ? t('conversation.copied') : t('conversation.copyMessage')"
                    @click.stop="copyMessageContent(message, $event, true)"
                    @keydown.enter.prevent="copyMessageContent(message, $event, true)"
                    @keydown.space.prevent="copyMessageContent(message, $event, true)"
                  >
                    <CheckmarkCircleOutline v-if="isMessageCopied(message.id)" />
                    <CopyOutline v-else />
                  </button>
                </div>
              </div>
              <template v-if="message.role === 'agent'">
                <template v-if="isAgentReplyExpanded(message)">
                  <ConversationResponseStatus :message="message" inline-process>
                  <ConversationHarnessTimeline v-if="message.agentKind === 'deepseek-harness' && messageHasTrace(message)"
                    :events="messageWorkstreamEvents(message)" :status="messageTraceStatus(message)" />
                  <ConversationWorkstream
                    @inspect="openTraceForMessage(message, $event)"
                    v-if="message.agentKind !== 'deepseek-harness' && messageHasTrace(message)"
                    :events="messageWorkstreamEvents(message)"
                    inline-tools
                    :status="messageTraceStatus(message)"
                    :type-label="traceEventTypeLabel"
                    :event-title="traceEventTitle"
                    :status-label="runStatusLabel"
                    :mention-profiles="mentionProfiles"
                  />
                  </ConversationResponseStatus>
                  <div
                    class="message-copy-surface message-answer"
                    :class="{ copied: isMessageCopied(message.id) }"
                  >
                    <MarkdownMessage
                      v-if="workstreamAnswer(message)"
                      :content="workstreamAnswer(message)"
                      :mention-profiles="mentionProfiles"
                      :defer-until-visible="messageIndex < messages.length - 20"
                    />
                    <span
                      v-else-if="!message.content && messageTraceStatus(message) === 'completed'"
                      class="trace-empty-output"
                    >{{ t('trace.noConclusion') }}</span>
                    <span v-else-if="!message.content && ['failed', 'stopped', 'timeout', 'interrupted', 'cancelled'].includes(messageTraceStatus(message))"
                      class="trace-terminal-output">{{ runStatusLabel(messageTraceStatus(message)) }}</span>
                  </div>
                  <ConversationChangeSummary
                    v-if="message.role === 'agent' && message.trace?.context?.outcomeRefs?.artifactIds?.length"
                    :api="localArtifactsApi"
                    :group-id="activeGroup?.id || ''"
                    :message="message"
                    :allow-revert="activeGroup.allowWrite && !activeRun"
                  />
                <details
                  v-if="messageExecutionSteps(message).length && !messageHasTrace(message)"
                  class="execution-details"
                >
                  <summary>
                    <TerminalOutline />
                    <span>{{ t('conversation.executionProcess') }}</span>
                    <small>{{ messageExecutionSteps(message).length }}</small>
                    <time v-if="messageElapsedLabel(message)">{{ messageElapsedLabel(message) }}</time>
                  </summary>
                  <ol>
                    <li v-for="(step, index) in messageExecutionSteps(message)" :key="`${message.id}-${index}`">
                      <span>{{ localizedStepTitle(step, index) }}</span>
                      <small :class="runStatusTone(step.status)">{{ runStatusLabel(step.status) }}</small>
                    </li>
                  </ol>
                </details>
                <ConversationActivityIndicator :message="message" :waiting-for-input="messageWaitingForInput(message)"
                  :can-stop="Boolean(stopRun) && canStopMessage(message)" :stopping="Boolean(stoppingRun) && canStopMessage(message)"
                  @stop="stopRun" />
                </template>
              </template>
              <template v-else>
                <div v-if="imageMessageAttachments(message).length" class="message-attachment-grid sent-message-images"
                  :class="{ 'multiple-images': imageMessageAttachments(message).length > 1 }">
                  <SentMessageImage v-for="attachment in imageMessageAttachments(message)" :key="attachment.id"
                    v-attachment-preview="attachment" :name="attachment.name"
                    :src="attachmentPreviewUrl(attachment) || (['image/gif', 'image/webp'].includes(attachment.mimeType) ? attachmentMediaUrl(attachment) : '')"
                    :state="attachmentPreviewState(attachment)"
                    @preview="openMediaPreview(attachment)" />
                </div>
                <div
                  v-if="message.content
                      || (activeGroup.conversationType !== 'direct' && messageTargetKinds(message).length)
                      || messageSkills(message).length
                      || messageKnowledgeBases(message).length"
                  class="user-message-flow"
                >
                  <div
                    :ref="element => setUserMessageContentElement(message.id, element)"
                    class="message-content message-copy-surface user-message-content"
                    :class="{
                      copied: isMessageCopied(message.id),
                      collapsed: isUserMessageCollapsed(message.id),
                    }"
                  >
                    <span
                      v-if="messageSkills(message).length || messageKnowledgeBases(message).length"
                      class="message-skill-list"
                    ><span v-for="skill in messageSkills(message)" :key="skillKey(skill)">
                        <LibraryOutline aria-hidden="true" />
                        {{ skill.name || skill.slug }}
                      </span><span
                        v-for="source in messageKnowledgeBases(message)"
                        :key="`knowledge:${source.kind}`"
                        class="message-knowledge-base"
                        :title="knowledgeBaseName(source.kind)"
                        :aria-label="knowledgeBaseName(source.kind)"
                      >
                        <img :src="knowledgeBaseLogo(source.kind)" alt="" />
                      </span></span><HistoryMessage
                      v-if="message.content"
                      class="user-message-markdown"
                      :content="message.content"
                      :defer-until-visible="messageIndex < messages.length - 20"
                    />
                  </div>
                  <button
                    v-if="isUserMessageCollapsible(message.id)"
                    class="user-message-expand-button"
                    type="button"
                    :aria-expanded="String(!isUserMessageCollapsed(message.id))"
                    @click.stop="toggleUserMessageExpansion(message.id)"
                  >
                    {{ isUserMessageCollapsed(message.id)
                      ? t('conversation.expandMessage')
                      : t('conversation.collapseMessage') }}
                  </button>
                </div>
                <button
                  v-if="isTopicRoot(message)"
                  class="topic-toggle topic-reply-summary"
                  type="button"
                  :aria-expanded="isTopicExpanded(message.id) ? 'true' : 'false'"
                  :aria-label="topicToggleLabel(message.id)"
                  @click="toggleTopic(message.id)"
                >
                  <span class="topic-reply-avatars" aria-hidden="true">
                    <span
                      v-for="kind in topicReplyAgentKinds(message.id)"
                      :key="kind"
                      class="topic-reply-avatar-wrap"
                      :class="{ cloud: isCloudAgentKind(kind) }"
                    >
                      <img
                        :src="agentLogo(kind, theme)"
                        :alt="agentLabel(kind)"
                      />
                      <CloudOutline v-if="isCloudAgentKind(kind)" aria-hidden="true" />
                    </span>
                  </span>
                  <span>{{ topicReplyLabel(topicReplyCount(message.id)) }}</span>
                  <ChevronDownOutline :class="{ collapsed: !isTopicExpanded(message.id) }" />
                </button>
              </template>
              <div
                v-if="(mediaMessageAttachments(message).length || documentMessageAttachments(message).length)
                  && (message.role !== 'agent' || isAgentReplyExpanded(message))"
                class="message-attachment-grid"
              >
                <figure
                  v-for="attachment in mediaMessageAttachments(message)"
                  :key="attachment.id"
                  v-attachment-preview="isImageAttachment(attachment) ? attachment : null"
                  :class="`media-${attachmentKind(attachment)}`"
                >
                  <button
                    v-if="isImageAttachment(attachment) && (attachmentPreviewUrl(attachment) || attachmentMediaUrl(attachment))"
                    class="message-media-preview-trigger"
                    type="button"
                    :title="t('attachment.preview', { name: attachment.name })"
                    :aria-label="t('attachment.preview', { name: attachment.name })"
                    @click="openMediaPreview(attachment)"
                  >
                    <img
                      :src="attachmentPreviewUrl(attachment) || attachmentMediaUrl(attachment)"
                      :alt="attachment.name"
                      loading="lazy"
                      decoding="async"
                    />
                  </button>
                  <audio
                    v-else-if="attachmentKind(attachment) === 'audio'"
                    :src="attachmentMediaUrl(attachment)"
                    :aria-label="attachment.name"
                    controls
                    preload="metadata"
                  />
                  <button
                    v-else-if="attachmentKind(attachment) === 'video'"
                    class="message-media-preview-trigger"
                    type="button"
                    :title="t('attachment.preview', { name: attachment.name })"
                    :aria-label="t('attachment.preview', { name: attachment.name })"
                    @click="openMediaPreview(attachment)"
                  >
                    <video
                      :src="attachmentMediaUrl(attachment)"
                      :aria-label="attachment.name"
                      muted
                      preload="metadata"
                      playsinline
                    />
                  </button>
                  <figcaption
                    v-if="attachmentKind(attachment) !== 'file' && message.role !== 'agent'"
                    :title="attachment.name"
                  >
                    {{ attachment.name }}
                  </figcaption>
                </figure>
                <div
                  v-if="documentMessageAttachments(message).length"
                  class="message-document-list"
                >
                  <div v-for="attachment in documentMessageAttachments(message)" :key="attachment.id" class="message-document-entry">
                  <button
                    class="message-document-attachment"
                    type="button"
                    :title="t('attachment.open', { name: attachment.name })"
                    :aria-label="t('attachment.open', { name: attachment.name })"
                    @click="openAttachment(attachment)"
                  >
                    <component
                      :is="attachmentDocumentIcon(attachment)"
                      class="message-document-icon"
                      :data-document-icon="attachmentDocumentIconName(attachment)"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>{{ attachment.name }}</strong>
                      <small>{{ attachmentTypeLabel(attachment) }} · {{ formatAttachmentSize(attachment) }}</small>
                    </span>
                    <OpenOutline aria-hidden="true" />
                  </button>
                  <AttachmentFile v-if="fileApi?.inspect" compact :attachment="attachment" :api="fileApi" />
                  </div>
                </div>
              </div>
              <div v-if="message.role === 'agent'" class="message-footer-actions">
                <button v-if="message.content" class="message-copy-button" type="button"
                  :data-tooltip="isMessageCopied(message.id) ? t('conversation.copied') : t('conversation.copyMessage')"
                  :aria-label="isMessageCopied(message.id) ? t('conversation.copied') : t('conversation.copyMessage')"
                  @click.stop="copyMessageContent(message, $event, true)">
                  <CheckmarkCircleOutline v-if="isMessageCopied(message.id)" /><CopyOutline v-else />
                </button>
                <button
                  v-if="messageHasTrace(message) && !executionEvents(messageTraceEvents(message)).length && !retryActivity(messageTraceEvents(message), messageTraceStatus(message))"
                  class="message-trace-button message-trace-surface worklog-inspect"
                  type="button"
                  :data-tooltip="t('trace.viewProcess')"
                  :aria-label="t('trace.viewProcess')"
                  @click.stop="openTraceForMessage(message, $event.currentTarget)"
                ><OpenOutline aria-hidden="true" /></button>
                <div
                  v-if="responseVersionInfo(message).total > 1"
                  class="response-version-controls"
                  :aria-label="t('conversation.responseVersions')"
                >
                  <button
                    type="button"
                    :disabled="!responseVersionInfo(message).hasPrevious"
                    :data-tooltip="t('conversation.previousResponseVersion')"
                    :title="t('conversation.previousResponseVersion')"
                    :aria-label="t('conversation.previousResponseVersion')"
                    @click.stop="selectResponseVersion(message, -1)"
                  >
                    <ChevronBackOutline />
                  </button>
                  <span aria-live="polite">
                    {{ t('conversation.responseVersion', responseVersionInfo(message)) }}
                  </span>
                  <button
                    type="button"
                    :disabled="!responseVersionInfo(message).hasNext"
                    :data-tooltip="t('conversation.nextResponseVersion')"
                    :title="t('conversation.nextResponseVersion')"
                    :aria-label="t('conversation.nextResponseVersion')"
                    @click.stop="selectResponseVersion(message, 1)"
                  >
                    <ChevronForwardOutline />
                  </button>
                </div>
                <button
                  v-if="!message.provisional"
                  class="message-regenerate-button"
                  type="button"
                  :disabled="messageRegenerateDisabled(message)"
                  :data-tooltip="messageRegenerateTitle(message)"
                  :aria-label="messageRegenerateTitle(message)"
                  @click.stop="regenerateMessage(message)"
                >
                  <RefreshOutline :class="{ spinning: isMessageRegenerating(message) }" />
                </button>
                <button class="message-reply-toggle" type="button"
                  :data-tooltip="t(isAgentReplyExpanded(message) ? 'conversation.collapseAgentResponse' : 'conversation.expandAgentResponse', { agent: agentLabel(message.agentKind) })"
                  :aria-label="t(isAgentReplyExpanded(message) ? 'conversation.collapseAgentResponse' : 'conversation.expandAgentResponse', { agent: agentLabel(message.agentKind) })"
                  :aria-expanded="String(isAgentReplyExpanded(message))" @click.stop="toggleAgentReply(message)">
                  <ChevronDownOutline :class="{ expanded: isAgentReplyExpanded(message) }" />
                </button>
                <time :datetime="message.createdAt">{{ formatTime(message.createdAt) }}</time>
              </div>
            </div>
          </template>
          </template>
          <span v-else class="message-row-window-spacer" aria-hidden="true" />
        </article>
  </div>
  <AttachmentMediaPreview
    v-if="mediaPreviewAttachment"
    :attachment="mediaPreviewAttachment"
    :close-label="t('attachment.closePreview')"
    :source="attachmentMediaUrl(mediaPreviewAttachment)"
    :type="attachmentKind(mediaPreviewAttachment)"
    @close="closeMediaPreview"
  />
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArchiveOutline, CheckmarkCircleOutline, ChevronBackOutline, ChevronDownOutline, ChevronForwardOutline, CloudOutline, CloseOutline, CodeOutline, CopyOutline, DocumentOutline, DocumentTextOutline, EaselOutline, GridOutline, LibraryOutline, OpenOutline, ReaderOutline, RefreshOutline, TerminalOutline, WarningOutline } from '@vicons/ionicons5'
import { agentLabel, agentLogo, isCloudAgentKind } from '../catalog.js'
import { skillKey } from '../composables/useComposerContext.js'
import { locale } from '../i18n.js'
import { messageKnowledgeBases, messageSkills, messageTargetKinds } from '../messageContext.js'
import { isAgentFailureMessage, isAgentTerminalMessage, messageWorkstreamEvents, responseVersionRootId, workstreamAnswer } from '../conversationTimelineModel.js'
import AttachmentMediaPreview from './AttachmentMediaPreview.vue'
import AttachmentFile from './AttachmentFile.vue'
import { desktopApi } from '../desktop.js'
import SentMessageImage from './SentMessageImage.vue'
import MarkdownMessage from './MarkdownMessage.vue'
import HistoryMessage from './HistoryMessage.vue'
import ConversationWorklog from './ConversationWorklog.vue'
import ConversationWorkstream from './ConversationWorkstream.vue'
import ConversationHarnessTimeline from './ConversationHarnessTimeline.vue'
import ConversationResponseStatus from './ConversationResponseStatus.vue'
import ConversationActivityIndicator from './ConversationActivityIndicator.vue'
import ConversationChangeSummary from './ConversationChangeSummary.vue'
import { completedExecutionEvents, executionEvents, retryActivity } from '../workstreamPresentation.js'
import { useMessageRowWindow } from '../composables/useMessageRowWindow.js'

const props = defineProps({
  controller: { type: Object, required: true },
  messages: { type: Array, required: true },
  userIdPrefix: { type: String, default: '' },
})

const {
  activeGroup,
  activeRun,
  attachmentKind,
  attachmentMediaUrl,
  attachmentPreviewState,
  attachmentPreviewUrl,
  attachmentTypeLabel,
  copyMessageContent,
  dismissSystemMessage,
  formatTime,
  formatAttachmentSize,
  isActiveRunTopic,
  isAgentReplyExpanded,
  isDirectTraceOpen,
  isDismissibleSystemWarning,
  isImageAttachment,
  isMessageCopied,
  isMessageRegenerating,
  isTopicExpanded,
  isTopicRoot,
  knowledgeBaseLogo,
  knowledgeBaseName,
  localizedStepTitle,
  messageAgentRunId,
  messageAttachments,
  messageElapsedLabel,
  messageElementId,
  messageExecutionSteps,
  messageHasTrace,
  messageRegenerateDisabled,
  messageRegenerateTitle,
  messageThreadRootId,
  messageTraceEvents,
  messageTraceStatus,
  messageTraceSummary,
  openAttachment,
  openTraceForMessage,
  regenerateMessage,
  responseVersionInfo,
  runStatusLabel,
  runStatusTone,
  selectResponseVersion,
  syncDirectTraceDisclosure,
  stopRun,
  stoppingRun,
  t,
  terminalSystemConclusion,
  theme,
  toggleAgentReply,
  toggleTopic,
  topicReplyAgentKinds,
  topicReplyCount,
  topicReplyLabel,
  topicToggleLabel,
  traceEventTitle,
  traceEventTypeLabel,
  translateSystemMessage,
  vAttachmentPreview,
} = props.controller

// Keep this reference stable during streaming so saved replies do not reparse Markdown.
const mentionKinds = computed(() => (activeGroup.value?.agentKinds || []).join('\u0000'))
const mentionProfiles = computed(() => mentionKinds.value.split('\u0000').filter(Boolean)
  .map(kind => ({ kind, label: agentLabel(kind) })))
const messageListRoot = ref(null)
function estimateMessageRowHeight(message) {
  if (message.role === 'agent' && !isAgentReplyExpanded(message)) return 76
  const content = String(message.role === 'agent' ? workstreamAnswer(message) || message.content || '' : message.content || '')
  const lines = content.split(/\r?\n/).reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 100)), 0)
  const base = message.role === 'agent' ? 150 : message.role === 'user' ? 72 : 48
  return Math.max(68, Math.min(760, base + lines * 21))
}
const {
  isRendered: isMessageRendered,
  rowStyle: messageRowStyle,
  renderedIds: renderedMessageIds,
} = useMessageRowWindow({
  root: messageListRoot,
  messages: computed(() => props.messages),
  enabled: computed(() => !props.userIdPrefix),
  estimateHeight: estimateMessageRowHeight,
})
const fileApi = desktopApi()?.localAttachments
const localArtifactsApi = computed(() => props.controller.localArtifacts?.value || null)
function messageWaitingForInput(message) {
  return (props.controller.conversationHumanGates?.value || []).some(gate => gate.agentRunId
    ? gate.agentRunId === messageAgentRunId(message)
    : gate.agentKind === message.agentKind)
}

function canStopMessage(message) {
  const run = activeRun.value
  if (!run || !['running', 'waiting', 'preparing', 'streaming', 'in_progress'].includes(messageTraceStatus(message))) return false
  const agentRunId = messageAgentRunId(message)
  const traceRunId = message.traceRunId || message.liveAgentRun?.runId || message.trace?.runId
  if (traceRunId && traceRunId === run.runId) return true
  return Boolean(agentRunId && (run.agentRuns || []).some(agent => agent.agentRunId === agentRunId
    && ['running', 'waiting', 'preparing', 'streaming', 'in_progress'].includes(agent.status)))
}

// A token changes the live reply, not every saved reply's controls and SVGs.
// Include interactive state so copying, disclosures, versions and previews stay live.
function messageRenderDependencies(message) {
  const versions = responseVersionInfo(message)
  const topicRoot = isTopicRoot(message)
  return [
    message, activeGroup.value, theme.value, locale.value,
    isMessageRendered(message.id), messageRowStyle(message)?.minHeight || '',
    message.role === 'agent' && messageWorkstreamEvents(message).map(event => `${event.seq}:${event.status}:${event.summary}:${event.detail}`).join('\u0000'),
    isActiveRunTopic(message), isAgentReplyExpanded(message), isDirectTraceOpen(message),
    message.role === 'agent' && canStopMessage(message), message.role === 'agent' && stoppingRun?.value,
    message.role === 'agent' && messageWaitingForInput(message),
    isMessageCopied(message.id), messageRegenerateDisabled(message), isMessageRegenerating(message),
    versions.current, versions.total,
    topicRoot && isTopicExpanded(message.id), topicRoot && topicReplyCount(message.id),
    topicRoot && topicReplyAgentKinds(message.id).join('\u0000'),
    message.role === 'user' && isUserMessageCollapsible(message.id),
    message.role === 'user' && isUserMessageCollapsed(message.id),
    messageAttachments(message).map(attachment => `${attachment.id}:${attachmentPreviewUrl(attachment)}:${attachmentPreviewState(attachment)}:${attachmentMediaUrl(attachment)}`).join('\u0000'),
  ]
}

const USER_MESSAGE_COLLAPSE_HEIGHT = 216
const userMessageElements = new Map()
const collapsibleUserMessageIds = ref(new Set())
const expandedUserMessageIds = ref(new Set())
let userMessageResizeObserver = null
let userMessageMeasurementQueued = false
const mediaPreviewAttachment = ref(null)
const DOCUMENT_ICON_COMPONENTS = {
  archive: ArchiveOutline,
  code: CodeOutline,
  document: DocumentOutline,
  pdf: DocumentTextOutline,
  presentation: EaselOutline,
  spreadsheet: GridOutline,
  text: ReaderOutline,
}
const DOCUMENT_ICON_BY_EXTENSION = {
  '7z': 'archive', gz: 'archive', tar: 'archive', tgz: 'archive', zip: 'archive',
  c: 'code', cc: 'code', cjs: 'code', cpp: 'code', css: 'code', go: 'code', h: 'code',
  hpp: 'code', html: 'code', java: 'code', js: 'code', json: 'code', md: 'code', mjs: 'code',
  py: 'code', rs: 'code', sh: 'code', ts: 'code', tsx: 'code', vue: 'code', xml: 'code', yaml: 'code', yml: 'code',
  csv: 'spreadsheet', ods: 'spreadsheet', xls: 'spreadsheet', xlsx: 'spreadsheet',
  doc: 'text', docx: 'text', odt: 'text', rtf: 'text', txt: 'text',
  key: 'presentation', odp: 'presentation', ppt: 'presentation', pptx: 'presentation',
  pdf: 'pdf',
}

function sameIds(left, right) {
  return left.size === right.size && [...left].every(id => right.has(id))
}

function measureUserMessageContent() {
  if (userMessageMeasurementQueued) return
  userMessageMeasurementQueued = true
  void nextTick(() => {
    userMessageMeasurementQueued = false
    const nextCollapsibleIds = new Set()
    userMessageElements.forEach((element, id) => {
      if (element.scrollHeight > USER_MESSAGE_COLLAPSE_HEIGHT + 1) {
        nextCollapsibleIds.add(id)
      }
    })
    if (!sameIds(nextCollapsibleIds, collapsibleUserMessageIds.value)) {
      collapsibleUserMessageIds.value = nextCollapsibleIds
    }
    const nextExpandedIds = new Set(
      [...expandedUserMessageIds.value].filter(id => nextCollapsibleIds.has(id)),
    )
    if (!sameIds(nextExpandedIds, expandedUserMessageIds.value)) {
      expandedUserMessageIds.value = nextExpandedIds
    }
  })
}

function setUserMessageContentElement(id, element) {
  const messageId = String(id || '')
  if (!messageId) return
  const previous = userMessageElements.get(messageId)
  if (!element) {
    if (previous) userMessageResizeObserver?.unobserve(previous)
    userMessageElements.delete(messageId)
    return
  }
  if (previous && previous !== element) userMessageResizeObserver?.unobserve(previous)
  userMessageElements.set(messageId, element)
  userMessageResizeObserver?.observe(element)
  measureUserMessageContent()
}

function isUserMessageCollapsible(id) {
  return collapsibleUserMessageIds.value.has(String(id || ''))
}

function isUserMessageCollapsed(id) {
  const messageId = String(id || '')
  return isUserMessageCollapsible(messageId) && !expandedUserMessageIds.value.has(messageId)
}

function toggleUserMessageExpansion(id) {
  const messageId = String(id || '')
  if (!isUserMessageCollapsible(messageId)) return
  const next = new Set(expandedUserMessageIds.value)
  if (next.has(messageId)) next.delete(messageId)
  else next.add(messageId)
  expandedUserMessageIds.value = next
}

watch(() => props.messages.filter(message => message.role === 'user')
  .map(message => `${message.id}\u0000${message.content}`).join('\u0001'), measureUserMessageContent,
{ flush: 'post', immediate: true })

onMounted(() => {
  if (typeof ResizeObserver === 'function') {
    userMessageResizeObserver = new ResizeObserver(measureUserMessageContent)
    userMessageElements.forEach(element => userMessageResizeObserver.observe(element))
  }
  measureUserMessageContent()
})

onBeforeUnmount(() => userMessageResizeObserver?.disconnect())

function openMediaPreview(attachment) {
  if (!['image', 'video'].includes(attachmentKind(attachment)) || !attachmentMediaUrl(attachment)) return
  mediaPreviewAttachment.value = attachment
}

function closeMediaPreview() {
  mediaPreviewAttachment.value = null
}


function attachmentDocumentIconName(attachment) {
  const extension = String(attachment?.name || '').split('.').pop()?.toLowerCase() || ''
  return DOCUMENT_ICON_BY_EXTENSION[extension] || 'document'
}

function attachmentDocumentIcon(attachment) {
  return DOCUMENT_ICON_COMPONENTS[attachmentDocumentIconName(attachment)] || DocumentOutline
}

function mediaMessageAttachments(message) {
  return messageAttachments(message).filter(attachment => attachmentKind(attachment) !== 'file'
    && !(message.role === 'user' && isImageAttachment(attachment)))
}

function imageMessageAttachments(message) {
  return messageAttachments(message).filter(isImageAttachment)
}

function documentMessageAttachments(message) {
  return messageAttachments(message).filter(attachment => attachmentKind(attachment) === 'file')
}

</script>
