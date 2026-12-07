<template>
  <section v-if="loading || loadError || changes.length" class="conversation-change-summary">
    <header class="change-summary-header">
      <div class="change-summary-title">
        <CodeOutline aria-hidden="true" />
        <strong>{{ t(changes.some(change => !change.hasDiff) ? 'conversation.changes.filesTitle' : 'conversation.changes.title', { count: changes.length }) }}</strong>
        <span v-if="changes.some(change => change.hasDiff)" class="change-summary-totals">
          <span class="added">+{{ additions }}</span>
          <span class="removed">−{{ removals }}</span>
        </span>
      </div>
      <button
        v-if="changes.length"
        class="change-summary-toggle"
        type="button"
        :aria-expanded="String(expanded)"
        @click="toggleChanges"
      >
        {{ expanded ? t('conversation.changes.hide') : t('conversation.changes.view') }}
        <ChevronDownOutline :class="{ expanded }" aria-hidden="true" />
      </button>
    </header>
    <p v-if="omittedCount" class="change-summary-omitted">
      {{ t('conversation.changes.omitted', { count: omittedCount }) }}
    </p>

    <p v-if="loading && !changes.length" class="change-summary-state">
      {{ t('conversation.changes.loading') }}
    </p>
    <p v-else-if="loadError && !changes.length" class="change-summary-state" role="status">
      {{ t('conversation.changes.loadError') }}
    </p>

    <div v-if="changes.length" class="change-summary-body">
      <ul class="change-summary-files">
        <li v-for="change in visibleChanges" :key="change.path">
          <button
            type="button"
            :class="{ selected: selectedPath === change.path }"
            :aria-pressed="String(selectedPath === change.path)"
            @click="selectChange(change)"
          >
            <span class="change-file-name" :title="change.path">{{ change.path }}</span>
            <small class="change-file-status" :data-status="change.status">
              {{ t(`conversation.changes.status.${change.status}`) }}
            </small>
            <span v-if="change.hasDiff" class="change-file-totals">
              <span class="added">+{{ change.additions }}</span>
              <span class="removed">−{{ change.removals }}</span>
            </span>
          </button>
        </li>
      </ul>

      <button
        v-if="changes.length > MAX_VISIBLE_FILES"
        class="change-summary-more"
        type="button"
        @click="showAll = !showAll"
      >
        {{ showAll
          ? t('conversation.changes.showFewer')
          : t('conversation.changes.showMore', { count: changes.length - visibleChanges.length }) }}
      </button>

      <pre v-if="expanded && selectedChange?.hasDiff" class="change-summary-diff"><code><span
        v-for="(line, index) in selectedLines"
        :key="index"
        :class="line.kind"
      >{{ line.text }}{{ index < selectedLines.length - 1 ? '\n' : '' }}</span></code></pre>
      <p v-if="expanded && selectedChange && !selectedChange.hasDiff" class="change-summary-hint">{{ t('conversation.changes.binary') }}</p>
      <button v-if="expanded && selectedChange?.hasDiff && allowRevert && api?.revertChange" class="change-summary-more"
        type="button" :disabled="reverting || revertedPaths.has(selectedPath)" @click="revertSelected">
        {{ t(revertedPaths.has(selectedPath) ? 'conversation.changes.reverted' : reverting ? 'conversation.changes.reverting' : 'conversation.changes.revert') }}
      </button>
      <p v-if="revertError" class="change-summary-state" role="alert">{{ t('conversation.changes.revertError') }}</p>
      <p v-if="expanded && !selectedChange && changes.length" class="change-summary-hint">
        {{ t('conversation.changes.selectFile') }}
      </p>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ChevronDownOutline, CodeOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'

const props = defineProps({
  api: { type: Object, default: null },
  groupId: { type: String, default: '' },
  message: { type: Object, required: true },
  allowRevert: Boolean,
})

const MAX_VISIBLE_FILES = 3
const changes = ref([])
const omittedCount = ref(0)
const loading = ref(false)
const loadError = ref(false)
const expanded = ref(false)
const showAll = ref(false)
const selectedPath = ref('')
const reverting = ref(false)
const revertError = ref(false)
const revertedPaths = ref(new Set())
let requestId = 0

const trace = computed(() => props.message?.trace || {})
const outcomeArtifactIds = computed(() => Array.isArray(
  trace.value?.context?.outcomeRefs?.artifactIds,
) ? trace.value.context.outcomeRefs.artifactIds : [])
const visibleChanges = computed(() => showAll.value
  ? changes.value : changes.value.slice(0, MAX_VISIBLE_FILES))
const selectedChange = computed(() => changes.value.find(
  change => change.path === selectedPath.value,
) || null)
const selectedLines = computed(() => {
  let inHunk = false
  return String(selectedChange.value?.content || '').split(/\r?\n/u).map((text) => {
    if (text.startsWith('@@')) inHunk = true
    const kind = text.startsWith('@@') ? 'hunk'
      : (inHunk && text.startsWith('+') ? 'added'
        : inHunk && text.startsWith('-') ? 'removed' : '')
    return { text, kind }
  })
})
const additions = computed(() => changes.value.reduce((sum, change) => sum + change.additions, 0))
const removals = computed(() => changes.value.reduce((sum, change) => sum + change.removals, 0))
const requestKey = computed(() => [
  props.groupId,
  trace.value.runId || '',
  trace.value.agentRunId || '',
  [...outcomeArtifactIds.value].join(','),
].join('\u0000'))

watch(requestKey, () => { void loadChanges() }, { immediate: true })

function parseChange(artifact, content) {
  const chunks = []
  let current = []
  let omitted = 0
  for (const line of String(content || '').split(/\r?\n/u)) {
    const omittedMatch = line.match(/^# Veil omitted (\d+) additional changed files\.$/u)
    if (omittedMatch) {
      omitted += Number(omittedMatch[1]) || 0
      continue
    }
    if (line.startsWith('diff --git ')) {
      if (current.length) chunks.push(current)
      current = [line]
    } else if (current.length) current.push(line)
  }
  if (current.length) chunks.push(current)
  return {
    omitted,
    changes: chunks.map(lines => {
      const header = lines.join('\n')
      const firstHunk = lines.findIndex(line => line.startsWith('@@'))
      const fileHeader = firstHunk < 0 ? lines : lines.slice(0, firstHunk)
      const body = firstHunk < 0 ? [] : lines.slice(firstHunk + 1)
      const addedPath = fileHeader.find(line => line.startsWith('+++ b/'))?.slice(6)
      const removedPath = fileHeader.find(line => line.startsWith('--- a/'))?.slice(6)
      const path = addedPath || removedPath || fileHeader[0]?.match(/^diff --git a\/(.+) b\/\1$/)?.[1] || artifact.name
      return {
        artifactId: artifact.artifactId,
        path,
        status: fileHeader.includes('new file mode 100644') ? 'added'
          : fileHeader.includes('deleted file mode 100644') ? 'deleted' : 'modified',
        additions: body.filter(line => line.startsWith('+')).length,
        removals: body.filter(line => line.startsWith('-')).length,
        hasDiff: firstHunk >= 0,
        content: header,
      }
    }),
  }
}

async function loadChanges() {
  const currentRequest = ++requestId
  const groupId = props.groupId
  const runId = String(trace.value.runId || '')
  const agentRunId = String(trace.value.agentRunId || '')
  const referencedIds = new Set(outcomeArtifactIds.value)
  changes.value = []
  revertedPaths.value = new Set()
  revertError.value = false
  selectedPath.value = ''
  omittedCount.value = 0
  loadError.value = false
  showAll.value = false
  if (!props.api?.listArtifacts || !props.api?.previewArtifact
      || !groupId || !runId || !agentRunId || !referencedIds.size) {
    loading.value = false
    return
  }

  loading.value = true
  try {
    const artifacts = await props.api.listArtifacts(groupId)
    if (currentRequest !== requestId) return
    const candidates = (Array.isArray(artifacts) ? artifacts : []).filter(artifact => (
      referencedIds.has(artifact?.artifactId)
      && artifact.type === 'diff'
      && artifact.name === 'workspace-changes.patch'
      && artifact.producedBy?.runId === runId
      && artifact.producedBy?.agentRunId === agentRunId
    )).slice(0, 1)
    const previews = await Promise.all(candidates.map(async artifact => {
      try {
        const response = await props.api.previewArtifact(groupId, artifact.artifactId)
        return { artifact, preview: response?.preview || null }
      } catch {
        return { artifact, preview: null }
      }
    }))
    if (currentRequest !== requestId) return
    const parsed = previews[0]?.preview?.status === 'ready'
      ? parseChange(previews[0].artifact, previews[0].preview.content)
      : { changes: [], omitted: 0 }
    changes.value = parsed.changes
    const paths = new Set(changes.value.map(change => change.path))
    for (const artifact of (Array.isArray(artifacts) ? artifacts : [])) {
      if (!referencedIds.has(artifact?.artifactId) || !artifact.locationPath || artifact.type === 'diff'
          || artifact.producedBy?.runId !== runId || artifact.producedBy?.agentRunId !== agentRunId
          || paths.has(artifact.locationPath)) continue
      paths.add(artifact.locationPath)
      changes.value.push({artifactId:artifact.artifactId,path:artifact.locationPath,status:'captured',hasDiff:false,additions:0,removals:0,content:''})
    }
    omittedCount.value = parsed.omitted
    if (changes.value.length) selectedPath.value = changes.value[0].path
  } catch {
    if (currentRequest === requestId) loadError.value = true
  } finally {
    if (currentRequest === requestId) loading.value = false
  }
}

function toggleChanges() {
  expanded.value = !expanded.value
}

function selectChange(change) {
  expanded.value = true
  selectedPath.value = change.path
  revertError.value = false
}

async function revertSelected() {
  const change = selectedChange.value
  if (!change || reverting.value || !props.allowRevert) return
  const key = requestKey.value
  reverting.value = true
  revertError.value = false
  try {
    await props.api.revertChange(props.groupId, change.artifactId, change.path)
    if (key === requestKey.value) revertedPaths.value = new Set([...revertedPaths.value, change.path])
  } catch { if (key === requestKey.value && selectedPath.value === change.path) revertError.value = true }
  finally { reverting.value = false }
}
</script>
