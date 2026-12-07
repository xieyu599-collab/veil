<template>
  <aside class="conversation-artifact-workbench" :aria-label="t('conversation.artifacts.title')">
    <button
      class="artifact-workbench-resizer"
      type="button"
      role="separator"
      aria-orientation="vertical"
      :aria-label="t('conversation.artifacts.resize')"
      @pointerdown="$emit('resize-start', $event)"
      @keydown="$emit('resize-key', $event)"
    />

    <header class="artifact-workbench-header">
      <div class="artifact-workbench-heading">
        <h2>{{ t('conversation.artifacts.title') }}</h2>
        <small>{{ t('conversation.artifacts.count', { count: artifacts.length }) }}</small>
      </div>
      <button
        class="icon-button"
        type="button"
        :aria-label="t('conversation.artifacts.close')"
        :title="t('conversation.artifacts.close')"
        @click="$emit('close')"
      >
        <CloseOutline />
      </button>
    </header>

    <div class="artifact-workbench-content">
      <section class="artifact-workbench-browser" :aria-label="t('conversation.artifacts.title')">
        <nav class="artifact-workbench-tabs" :aria-label="t('conversation.artifacts.title')">
          <button
            type="button"
            :aria-pressed="String(activeTab === 'changes')"
            @click="activeTab = 'changes'"
          >
            {{ t('conversation.artifacts.changes') }}
          </button>
          <button
            type="button"
            :aria-pressed="String(activeTab === 'documents')"
            @click="activeTab = 'documents'"
          >
            {{ t('conversation.artifacts.documents') }}
          </button>
        </nav>

        <p v-if="loading && !artifacts.length" class="artifact-workbench-state">
          {{ t('conversation.artifacts.loading') }}
        </p>
        <p v-else-if="loadError" class="artifact-workbench-state" role="status">
          {{ t('conversation.artifacts.loadError') }}
        </p>
        <p v-else-if="!artifacts.length" class="artifact-workbench-state">
          <FolderOutline class="artifact-empty-icon" aria-hidden="true" />
          {{ t('conversation.artifacts.empty') }}
        </p>
        <p v-else-if="!visibleArtifacts.length" class="artifact-workbench-state">
          {{ activeTab === 'changes'
            ? t('conversation.artifacts.emptyChanges')
            : t('conversation.artifacts.emptyDocuments') }}
        </p>
        <div v-else class="artifact-workbench-list">
          <button
            v-for="artifact in visibleArtifacts"
            :key="artifact.artifactId"
            class="artifact-workbench-item"
            :class="{ active: selectedArtifactId === artifact.artifactId }"
            type="button"
            :aria-pressed="String(selectedArtifactId === artifact.artifactId)"
            @click="selectedArtifactId = artifact.artifactId"
          >
            <span class="artifact-workbench-item-name" :title="artifact.name">{{ artifact.name }}</span>
            <small v-if="artifact.locationPath" class="artifact-workbench-item-path" :title="artifact.locationPath">
              {{ artifact.locationPath }}
            </small>
            <small class="artifact-workbench-item-source">
              {{ t('conversation.artifacts.source', { agent: agentLabel(artifact.producedBy?.agentKind) }) }}
            </small>
          </button>
        </div>
      </section>

      <article class="artifact-workbench-preview" aria-live="polite">
        <template v-if="selectedArtifact">
          <header class="artifact-preview-header">
            <strong :title="selectedArtifact.name">{{ selectedArtifact.name }}</strong>
            <button v-if="selectedArtifact.hasContent" type="button" :disabled="exporting" @click="exportArtifact">{{ t('conversation.artifacts.saveAs') }}</button>
            <small v-if="exportError" role="alert">{{ t('conversation.artifacts.saveError') }}</small>
            <small>{{ t('conversation.artifacts.source', { agent: agentLabel(selectedArtifact.producedBy?.agentKind) }) }}</small>
            <small v-if="selectedArtifact.producedBy?.runId" class="artifact-preview-run-id">
              {{ selectedArtifact.producedBy.runId }}
            </small>
          </header>

          <p v-if="previewLoading" class="artifact-workbench-state">
            {{ t('conversation.artifacts.loading') }}
          </p>
          <p v-else-if="previewLoadError" class="artifact-workbench-state" role="status">
            {{ t('conversation.artifacts.previewError') }}
          </p>
          <p v-else-if="preview?.status === 'too-large'" class="artifact-workbench-state">
            {{ t('conversation.artifacts.tooLarge') }}
          </p>
          <p v-else-if="preview?.status !== 'ready'" class="artifact-workbench-state">
            {{ preview?.status === 'unsupported'
              ? t('conversation.artifacts.noPreview')
              : t('conversation.artifacts.previewError') }}
          </p>
          <MarkdownMessage
            v-else-if="isMarkdown(selectedArtifact)"
            class="artifact-markdown-preview"
            :content="preview.content"
          />
          <pre v-else class="artifact-text-preview"><code><span
            v-for="(line, index) in previewLines"
            :key="index"
            :class="line.kind"
          >{{ line.text }}{{ index < previewLines.length - 1 ? '\n' : '' }}</span></code></pre>
        </template>
        <p v-else class="artifact-workbench-state artifact-workbench-empty-preview">
          <DocumentTextOutline class="artifact-empty-icon" aria-hidden="true" />
          {{ t('conversation.artifacts.selectHint') }}
        </p>
      </article>
    </div>
  </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { CloseOutline, FolderOutline, DocumentTextOutline } from '@vicons/ionicons5'
import { agentLabel } from '../catalog.js'
import { t } from '../i18n.js'
import MarkdownMessage from './MarkdownMessage.vue'

defineEmits(['close', 'resize-start', 'resize-key'])

const props = defineProps({
  controller: { type: Object, required: true },
})

const activeTab = ref('changes')
const artifacts = ref([])
const selectedArtifactId = ref('')
const preview = ref(null)
const loading = ref(false)
const loadError = ref(false)
const previewLoading = ref(false)
const previewLoadError = ref(false)
const exporting = ref(false), exportError = ref(false)
async function exportArtifact() {
  if (!selectedArtifact.value || exporting.value) return
  exporting.value = true; exportError.value = false
  try { await artifactApi.value.exportArtifact(groupId.value, selectedArtifact.value.artifactId) }
  catch { exportError.value = true }
  finally { exporting.value = false }
}
let listRequest = 0
let previewRequest = 0
let lastGroupId = ''

const activeGroup = computed(() => props.controller.activeGroup?.value || null)
const groupId = computed(() => String(activeGroup.value?.id || ''))
const activeMessages = computed(() => props.controller.activeMessages?.value || [])
const activeMessageSignature = computed(() => activeMessages.value.map(message => message.id).join('\u0000'))
const artifactApi = computed(() => props.controller.localArtifacts?.value || null)
const visibleArtifacts = computed(() => artifacts.value.filter(artifact => (
  activeTab.value === 'documents'
    ? ['document', 'structured-data', 'media', 'link'].includes(artifact.type)
    : !['document', 'structured-data', 'media', 'link'].includes(artifact.type)
)))
const selectedArtifact = computed(() => visibleArtifacts.value.find(
  artifact => artifact.artifactId === selectedArtifactId.value,
) || null)
const previewLines = computed(() => {
  if (!preview.value?.content) return []
  const isDiff = selectedArtifact.value?.type === 'diff'
    || /\.(?:diff|patch)$/iu.test(selectedArtifact.value?.name || '')
  return preview.value.content.split(/\r?\n/u).map((text) => {
    let kind = ''
    if (isDiff && text.startsWith('+') && !text.startsWith('+++')) kind = 'added'
    else if (isDiff && text.startsWith('-') && !text.startsWith('---')) kind = 'removed'
    else if (isDiff && text.startsWith('@@')) kind = 'hunk'
    return { text, kind }
  })
})

watch([groupId, activeMessageSignature], () => { void loadArtifacts() }, { immediate: true })
watch(visibleArtifacts, (items) => {
  if (!items.some(item => item.artifactId === selectedArtifactId.value)) {
    selectedArtifactId.value = items[0]?.artifactId || ''
  }
})
watch(selectedArtifact, artifact => { void loadPreview(artifact) }, { immediate: true })

async function loadArtifacts() {
  const request = ++listRequest
  const currentGroupId = groupId.value
  if (currentGroupId !== lastGroupId) {
    lastGroupId = currentGroupId
    artifacts.value = []
    selectedArtifactId.value = ''
  }
  if (!currentGroupId || !artifactApi.value?.listArtifacts) {
    artifacts.value = []
    selectedArtifactId.value = ''
    return
  }
  loading.value = true
  loadError.value = false
  try {
    const result = await artifactApi.value.listArtifacts(currentGroupId)
    if (request !== listRequest || currentGroupId !== groupId.value) return
    artifacts.value = Array.isArray(result) ? result.filter(item => (
      item && typeof item.artifactId === 'string' && typeof item.name === 'string'
    )) : []
  } catch {
    if (request !== listRequest) return
    loadError.value = true
  } finally {
    if (request === listRequest) loading.value = false
  }
}

async function loadPreview(artifact) {
  const request = ++previewRequest
  preview.value = null
  previewLoadError.value = false
  if (!artifact || !groupId.value || !artifactApi.value?.previewArtifact) {
    previewLoading.value = false
    return
  }
  previewLoading.value = true
  try {
    const result = await artifactApi.value.previewArtifact(groupId.value, artifact.artifactId)
    if (request !== previewRequest || selectedArtifact.value?.artifactId !== artifact.artifactId) return
    preview.value = result?.preview || { status: 'unavailable' }
  } catch {
    if (request !== previewRequest) return
    previewLoadError.value = true
  } finally {
    if (request === previewRequest) previewLoading.value = false
  }
}

function isMarkdown(artifact) {
  return artifact?.mediaType === 'text/markdown' || /\.(?:md|markdown)$/iu.test(artifact?.name || '')
}
</script>

<style scoped>
.conversation-artifact-workbench {
  position: relative;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  margin: 12px 16px 16px 8px;
  border: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
  border-radius: 20px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(12px);
  box-shadow: 0 12px 36px rgb(0 0 0 / 16%);
}

.artifact-workbench-resizer {
  position: absolute;
  z-index: 3;
  top: 0;
  bottom: 0;
  left: -5px;
  width: 10px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: col-resize;
  touch-action: none;
}

.artifact-workbench-resizer::after {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 4px;
  width: 2px;
  background: var(--accent);
  opacity: 0;
  content: '';
  transition: opacity var(--dur-fast) ease;
}

.artifact-workbench-resizer:hover::after,
.artifact-workbench-resizer:focus-visible::after {
  opacity: .55;
}

.artifact-workbench-header {
  min-width: 0;
  min-height: 62px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px 12px 20px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}

.artifact-workbench-heading {
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.artifact-workbench-heading h2 {
  overflow: hidden;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artifact-workbench-heading small,
.artifact-preview-header small {
  color: var(--muted);
  font-size: 11px;
}

.artifact-workbench-header .icon-button {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  border-radius: 50%;
}

.artifact-workbench-content {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(126px, 34%) minmax(0, 1fr);
}

.artifact-workbench-browser {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  border-right: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
}

.artifact-workbench-tabs {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px;
  margin: 12px 10px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--surface-active) 45%, transparent);
}

.artifact-workbench-tabs button {
  min-width: 0;
  flex: 1 1 0;
  padding: 6px 7px;
  overflow: hidden;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.artifact-workbench-tabs button[aria-pressed="true"] {
  background: var(--surface-active);
  color: var(--text);
}

.artifact-workbench-tabs button:focus-visible,
.artifact-workbench-item:focus-visible,
.artifact-workbench-resizer:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

.artifact-workbench-list {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 5px;
}

.artifact-workbench-item {
  width: 100%;
  min-width: 0;
  display: grid;
  gap: 3px;
  padding: 8px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-soft);
  text-align: left;
  cursor: pointer;
}

.artifact-workbench-item:hover,
.artifact-workbench-item.active {
  background: var(--surface-hover);
  color: var(--text);
}

.artifact-workbench-item-name,
.artifact-workbench-item-path,
.artifact-workbench-item-source {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artifact-workbench-item-name {
  font-family: var(--font-mono);
  font-size: 11px;
}

.artifact-workbench-item-path,
.artifact-workbench-item-source {
  color: var(--muted);
  font-size: 10px;
}

.artifact-workbench-preview {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: auto;
  overscroll-behavior: contain;
}

.artifact-preview-header {
  min-width: 0;
  display: grid;
  gap: 3px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.artifact-preview-header strong {
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artifact-preview-header .artifact-preview-run-id {
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artifact-workbench-state {
  align-self: center;
  justify-self: center;
  text-align: center;
  max-width: 32ch;
  margin: 0;
  padding: 16px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.artifact-workbench-empty-preview {
  text-align: center;
  grid-row: 1 / -1;
}

.artifact-empty-icon {
  display: block;
  width: 28px;
  height: 28px;
  margin: 0 auto 14px;
  opacity: .55;
}

.artifact-text-preview {
  min-width: 0;
  margin: 0;
  padding: 14px 16px 24px;
  overflow: auto;
  color: var(--text-soft);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.65;
  tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
}

.artifact-text-preview code { font: inherit; }
.artifact-text-preview .added { color: var(--success); background: color-mix(in srgb, var(--success-soft) 48%, transparent); }
.artifact-text-preview .removed { color: var(--danger); background: color-mix(in srgb, var(--danger-soft) 48%, transparent); }
.artifact-text-preview .hunk { color: var(--info); }

.artifact-markdown-preview {
  min-width: 0;
  padding: 14px 18px 28px;
  overflow: auto;
  color: var(--text-soft);
  font-size: 13px;
  line-height: 1.7;
}

.artifact-markdown-preview :deep(pre) {
  max-width: 100%;
  overflow: auto;
}

.artifact-markdown-preview :deep(table) {
  display: block;
  max-width: 100%;
  overflow: auto;
}

@media (max-width: 900px) {
  .artifact-workbench-content { grid-template-columns: minmax(120px, 30%) minmax(0, 1fr); }
}
</style>
