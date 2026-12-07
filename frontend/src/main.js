import { createApp } from 'vue'
import './styles.css'
import { migrateProductPreferences } from './product-preferences.js'

try { migrateProductPreferences() } catch { /* Keep legacy data if storage is unavailable. */ }

const { default: App } = location.hash === '#/consult'
  ? await import('./components/ConsultationWindow.vue')
  : await import('./App.vue')
createApp(App).mount('#app')
