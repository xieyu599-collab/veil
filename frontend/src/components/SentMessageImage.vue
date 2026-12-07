<template>
  <button
    class="sent-message-image message-media-preview-trigger"
    type="button"
    :data-preview-state="previewState"
    :aria-busy="previewState === 'loading'"
    :title="t('attachment.preview', { name })"
    :aria-label="t('attachment.preview', { name })"
    @click="$emit('preview')"
  >
    <img v-if="src && !failed" :key="src" :src="src" :alt="name"
      loading="lazy" decoding="async" @load="loaded = true" @error="failed = true" />
    <span v-if="previewState !== 'ready'" class="sent-image-placeholder" aria-hidden="true">
      <ImageOutline />
      <template v-if="previewState === 'error'"><span class="sent-image-name">{{ name }}</span><small>{{ t('attachment.previewUnavailable') }}</small></template>
      <small v-else>{{ t('attachment.previewLoading') }}</small>
    </span>
  </button>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ImageOutline } from '@vicons/ionicons5'
import { t } from '../i18n.js'

const props = defineProps({
  name: { type: String, required: true },
  src: { type: String, default: '' },
  state: { type: String, default: 'loading' },
})
defineEmits(['preview'])
const loaded = ref(false), failed = ref(false)
watch(() => props.src, () => { loaded.value = false; failed.value = false }, { flush: 'sync' })
const previewState = computed(() => failed.value || (!props.src && props.state === 'error')
  ? 'error' : props.src && loaded.value ? 'ready' : 'loading')
</script>

<style scoped>
.sent-message-image.message-media-preview-trigger {
  position: relative;
  display: grid;
  place-items: center;
  flex: 0 1 320px;
  width: 320px;
  max-width: 100%;
  min-width: 0;
  aspect-ratio: 4 / 3;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 16px;
  background: transparent;
  color: var(--muted);
  cursor: zoom-in;
}
.sent-message-image > img {
  position: absolute;
  right: 0;
  bottom: 0;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
  aspect-ratio: auto;
  display: block;
  object-fit: contain;
  object-position: right bottom;
  border-radius: 16px;
}
.sent-message-image[data-preview-state="loading"] > img { opacity: 0; }
.sent-message-image:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
.sent-image-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px;
  border-radius: inherit;
  background: color-mix(in srgb, var(--surface-hover) 65%, transparent);
}
.sent-image-placeholder > svg { width: 24px; height: 24px; }
.sent-image-placeholder > small { font-size: 11px; line-height: 1.5; }
.sent-image-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
</style>
