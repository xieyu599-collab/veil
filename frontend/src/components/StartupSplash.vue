<template>
  <section
    class="startup-splash"
    role="status"
    aria-live="polite"
    :aria-label="statusLabel"
  >
    <div class="startup-ambient" aria-hidden="true" />
    <div class="startup-shade" aria-hidden="true" />
    <div class="startup-scanlines" aria-hidden="true" />
    <div class="startup-sweep" aria-hidden="true" />
    <i v-for="particle in 4" :key="particle" class="startup-particle" :class="`startup-particle-${particle}`" aria-hidden="true" />
    <div class="startup-brand">
      <img class="startup-mark" :src="'./logos/veil-mark-dark.svg'" alt="" aria-hidden="true" style="width:80px;height:80px" />
      <h1>Veil</h1>
      <div class="startup-status">
        <span class="startup-status-light" aria-hidden="true" />
        <p>{{ statusLabel }}</p>
      </div>
      <div class="startup-progress" aria-hidden="true"><span /></div>
      <button v-if="waitingLong && canContinue" class="startup-continue" type="button" @click="emit('continue')">
        {{ t('startup.continue') }}
      </button>
    </div>
  </section>
</template>

<script setup>
import { t } from '../i18n.js'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  theme: { type: String, default: 'light' },
  discovering: { type: Boolean, default: false },
  canContinue: { type: Boolean, default: false },
})
const emit = defineEmits(['continue'])
const statusLabel = computed(() => t(props.discovering ? 'startup.discovering' : 'startup.restoring'))
const waitingLong = ref(false)
let waitTimer
function handleEscape(event) {
  if (event.key !== 'Escape' || !props.canContinue) return
  event.preventDefault()
  emit('continue')
}
onMounted(() => {
  waitTimer = setTimeout(() => { waitingLong.value = true }, 8000)
  window.addEventListener('keydown', handleEscape)
})
onBeforeUnmount(() => {
  clearTimeout(waitTimer)
  window.removeEventListener('keydown', handleEscape)
})
</script>

<style scoped>
.startup-splash {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: grid;
  overflow: hidden;
  padding: 24px;
  background: #171512;
  color: #fff;
}

.startup-ambient,
.startup-shade {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.startup-ambient {
  background:
    radial-gradient(ellipse at 50% 44%, rgb(104 166 179 / 19%) 0%, transparent 18%),
    radial-gradient(ellipse at 19% 82%, rgb(31 91 105 / 54%) 0%, transparent 44%),
    radial-gradient(ellipse at 83% 68%, rgb(155 87 53 / 28%) 0%, transparent 39%),
    radial-gradient(ellipse at 48% 105%, rgb(34 50 63 / 60%) 0%, transparent 46%),
    linear-gradient(145deg, #11151a 0%, #121519 48%, #181514 100%);
}

.startup-scanlines {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  opacity: 0.2;
  background-image: radial-gradient(circle, rgb(171 203 203 / 46%) 1px, transparent 1.65px);
  background-size: 13px 13px;
  mask-image: radial-gradient(ellipse at 50% 56%, transparent 0%, rgb(0 0 0 / 36%) 36%, #000 68%, transparent 92%);
}

.startup-sweep {
  position: absolute;
  inset: -55% -65%;
  z-index: 1;
  pointer-events: none;
  background: linear-gradient(110deg, transparent 46%, rgb(255 241 217 / 18%) 50%, transparent 54%);
  opacity: 0;
  transform: translateX(-45%);
  animation: startup-light-sweep 3.6s 1s ease-out both;
}

.startup-particle {
  position: absolute;
  z-index: 1;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: #fff1d7;
  box-shadow: 0 0 12px rgb(255 235 202 / 82%);
  animation: startup-float 4s ease-in-out infinite alternate;
}

.startup-particle-1 { left: 18%; top: 27%; animation-delay: -0.7s; }
.startup-particle-2 { left: 73%; top: 19%; width: 2px; height: 2px; animation-delay: -2.1s; }
.startup-particle-3 { left: 82%; top: 67%; width: 2px; height: 2px; animation-delay: -1.4s; }
.startup-particle-4 { left: 37%; top: 77%; width: 2px; height: 2px; animation-delay: -2.8s; }

.startup-shade {
  background:
    linear-gradient(0deg, rgb(14 13 12 / 76%) 0%, rgb(14 13 12 / 40%) 18%, transparent 52%),
    linear-gradient(90deg, rgb(14 13 12 / 46%) 0%, rgb(14 13 12 / 20%) 28%, transparent 62%),
    rgb(14 13 12 / 12%);
}

.startup-brand {
  position: absolute;
  left: clamp(32px, 6vw, 88px);
  bottom: clamp(36px, 7vh, 76px);
  z-index: 1;
  display: grid;
  justify-items: start;
  text-align: left;
  text-shadow: 0 2px 18px rgb(0 0 0 / 32%);
}

.startup-continue {
  margin-top: 20px;
  white-space: nowrap;
  padding: 8px 16px;
  border: 1px solid rgb(255 255 255 / 28%);
  border-radius: 20px;
  background: rgb(15 14 13 / 36%);
  color: rgb(255 255 255 / 84%);
  font-size: var(--text-xs);
  cursor: pointer;
  backdrop-filter: blur(12px);
}

.startup-mark {
  width: 58px;
  height: 44px;
  margin-bottom: 10px;
}

.startup-mark path {
  stroke: currentColor;
  stroke-width: 9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.startup-mark-left { animation: startup-join-left 240ms var(--ease-out) both; }
.startup-mark-right { animation: startup-join-right 240ms var(--ease-out) both; }
.startup-mark-dot {
  fill: #ff795e;
  transform-box: fill-box;
  transform-origin: center;
  animation: startup-pulse 1.8s ease-in-out infinite;
}

.startup-brand h1 {
  margin: 0;
  font-size: 27px;
  font-weight: var(--weight-medium);
  line-height: 1.3;
  letter-spacing: -0.7px;
}

.startup-status {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 11px;
}

.startup-status-light {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: #ff795e;
  box-shadow: 0 0 13px rgb(255 121 94 / 70%);
  animation: startup-pulse 1.8s ease-in-out infinite;
}

.startup-brand p {
  margin: 0;
  color: rgb(255 255 255 / 76%);
  font-size: var(--text-xs);
  line-height: 1.6;
}

.startup-progress {
  width: 112px;
  height: 2px;
  margin-top: 15px;
  overflow: hidden;
  border-radius: 2px;
  background: rgb(255 255 255 / 24%);
}

.startup-progress span {
  display: block;
  width: 36%;
  height: 100%;
  border-radius: inherit;
  background: #ff957b;
  animation: startup-progress-sweep 1.7s ease-in-out infinite;
}

.startup-leave-active {
  pointer-events: none;
  transition: opacity 480ms ease-in, transform 480ms ease-in;
}

.startup-leave-to {
  opacity: 0;
  transform: scale(1.018);
}

@keyframes startup-light-sweep {
  0% { opacity: 0; transform: translateX(-45%); }
  18% { opacity: 0.55; }
  100% { opacity: 0; transform: translateX(45%); }
}
@keyframes startup-float {
  from { opacity: 0.15; transform: translate3d(0, 5px, 0); }
  to { opacity: 0.65; transform: translate3d(2px, -7px, 0); }
}
@keyframes startup-join-left {
  from { opacity: 0; transform: translateX(-3px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes startup-join-right {
  from { opacity: 0; transform: translateX(3px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes startup-pulse {
  0%, 100% { opacity: 0.62; transform: scale(0.88); }
  50% { opacity: 1; transform: scale(1); }
}
@keyframes startup-progress-sweep {
  from { transform: translateX(-110%); }
  to { transform: translateX(310%); }
}

@media (prefers-reduced-motion: reduce) {
  .startup-particle,
  .startup-sweep,
  .startup-mark-left,
  .startup-mark-right,
  .startup-mark-dot,
  .startup-status-light,
  .startup-progress span { animation: none; }
  .startup-leave-active { transition: none; }
}
</style>
