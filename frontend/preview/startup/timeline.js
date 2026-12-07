// Preview-only timing. Real Agent initialization is deliberately not invoked.
export const OPENING_END = 10800
export const EXIT_MS = 300
export const clamp = value => Math.max(0, Math.min(1, value))
export const ramp = (time, start, end) => clamp((time - start) / (end - start))

export function previewTiming(seconds) {
  const readyAt = [12, 18, 30].includes(seconds) ? seconds * 1000 : 18000
  const exitAt = Math.max(12000, readyAt) + 650
  return { readyAt, exitAt, endAt: exitAt + EXIT_MS }
}

export function previewPhase(time, timing) {
  if (time >= timing.exitAt + EXIT_MS) return 'workspace'
  if (time >= timing.exitAt) return 'enter'
  if (time >= timing.readyAt && time >= OPENING_END) return 'ready'
  if (time >= OPENING_END) return 'extension'
  if (time >= 7430) return 'portrait'
  if (time >= 4180) return 'particles'
  return 'intro'
}
