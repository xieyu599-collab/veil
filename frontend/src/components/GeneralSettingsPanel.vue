<template>
  <section class="settings-panel general-settings-panel">
    <div class="general-interface-settings">
      <div class="general-settings-row">
        <div class="general-settings-copy">
          <h2 id="general-settings-language">{{ t('generalSettings.languageTitle') }}</h2>
          <p>{{ t('generalSettings.languageHint') }}</p>
        </div>
        <div class="choice-segmented" role="radiogroup" aria-labelledby="general-settings-language">
          <button
            v-for="option in languageOptions"
            :key="option.value"
            type="button"
            role="radio"
            :aria-checked="String(locale === option.value)"
            :class="{ active: locale === option.value }"
            :lang="option.lang"
            @click="setLocale(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
      <div v-if="notificationApi" class="general-settings-row">
        <div class="general-settings-copy">
          <h2 id="general-settings-notification-preview">{{ t('generalSettings.notificationPreview') }}</h2>
          <p>{{ t('generalSettings.notificationPreviewHint') }}</p>
          <p v-if="notificationError" role="alert">{{ t('generalSettings.notificationError') }}</p>
        </div>
        <button class="wallpaper-switch" type="button" role="switch"
          aria-labelledby="general-settings-notification-preview"
          :aria-checked="String(showReplyPreviews)" :disabled="notificationLoading"
          @click="saveNotificationPreference(!showReplyPreviews)">
          <span aria-hidden="true"></span>
        </button>
      </div>

      <div class="general-settings-row">
        <div class="general-settings-copy">
          <h2 id="general-settings-theme">{{ t('generalSettings.themeTitle') }}</h2>
          <p>{{ t('generalSettings.themeHint') }}</p>
        </div>
        <div class="choice-segmented" role="radiogroup" aria-labelledby="general-settings-theme">
          <button
            v-for="option in themeOptions"
            :key="option.value"
            type="button"
            role="radio"
            :aria-checked="String(themePreference === option.value)"
            :class="{ active: themePreference === option.value }"
            @click="setThemePreference(option.value)"
          >
            <component :is="option.icon" aria-hidden="true" />
            {{ t(option.labelKey) }}
          </button>
        </div>
      </div>

      <div class="general-settings-row">
        <div class="general-settings-copy">
          <h2 id="general-settings-wallpaper">{{ t('generalSettings.wallpaperTitle') }}</h2>
          <p>{{ t('generalSettings.wallpaperHint') }}</p>
        </div>
        <button
          class="wallpaper-switch"
          type="button"
          role="switch"
          aria-labelledby="general-settings-wallpaper"
          :aria-checked="String(wallpaperEnabled)"
          @click="setWallpaperEnabled(!wallpaperEnabled)"
        >
          <span aria-hidden="true"></span>
        </button>
      </div>
    </div>
    <PersonalMemorySettings />
    <AiapiWalletSettings />
    <DeepSeekAccountSettings />
    <MobileAccessSettings />
  </section>
</template>

<script setup>
import { computed, onMounted, ref, unref } from 'vue'
import { DesktopOutline, MoonOutline, SunnyOutline } from '@vicons/ionicons5'
import { locale as currentLocale, setLocale, t } from '../i18n.js'
import MobileAccessSettings from './MobileAccessSettings.vue'
import AiapiWalletSettings from './AiapiWalletSettings.vue'
import PersonalMemorySettings from './PersonalMemorySettings.vue'
import DeepSeekAccountSettings from './DeepSeekAccountSettings.vue'
import { desktopApi } from '../desktop.js'

const props = defineProps({
  setWallpaperEnabled: { type: Function, required: true },
  setThemePreference: { type: Function, required: true },
  themePreference: { type: [String, Object], required: true },
  wallpaperEnabled: { type: [Boolean, Object], required: true },
})

// Language names are shown in their own language, whatever the UI locale is.
const languageOptions = [
  { value: 'zh', label: '中文', lang: 'zh-CN' },
  { value: 'en', label: 'English', lang: 'en' },
]
const themeOptions = [
  { value: 'system', labelKey: 'generalSettings.themeSystem', icon: DesktopOutline },
  { value: 'light', labelKey: 'generalSettings.themeLight', icon: SunnyOutline },
  { value: 'dark', labelKey: 'generalSettings.themeDark', icon: MoonOutline },
]

const locale = currentLocale
const themePreference = computed(() => unref(props.themePreference))
const wallpaperEnabled = computed(() => Boolean(unref(props.wallpaperEnabled)))
const notificationApi = desktopApi()?.notificationPreferences
const showReplyPreviews = ref(true), notificationLoading = ref(true), notificationError = ref(false)
onMounted(async () => {
  try { const value = await notificationApi?.get(); if (typeof value?.showReplyPreviews === 'boolean') showReplyPreviews.value = value.showReplyPreviews }
  catch { notificationError.value = true }
  finally { notificationLoading.value = false }
})

function setThemePreference(value) {
  props.setThemePreference(value)
}

function setWallpaperEnabled(value) {
  props.setWallpaperEnabled(value)
}
async function saveNotificationPreference(value) {
  if (!notificationApi || notificationLoading.value) return
  notificationLoading.value = true
  notificationError.value = false
  try { const saved = await notificationApi.save({ showReplyPreviews: value }); showReplyPreviews.value = saved.showReplyPreviews }
  catch { notificationError.value = true }
  finally { notificationLoading.value = false }
}
</script>
