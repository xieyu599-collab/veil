export const PORTRAIT_START = 7180

export function portraitState(elapsed, exitAt, duration, playing, reduced = false) {
  const validDuration = Number.isFinite(duration) && duration > 0
  const active = elapsed >= PORTRAIT_START && elapsed < exitAt && validDuration && !reduced
  const position = active ? ((elapsed - PORTRAIT_START) / 1000) % duration : 0
  return { active, position, playing: active && playing }
}

// Use the native video clock while playing. Seeking only on explicit user
// actions avoids repeatedly flushing the hardware decoder on animation frames.
export function createPortraitPlayback(video, reduced = false) {
  let unavailable = reduced, requested = false, disposed = false, generation = 0
  const ready = reduced ? Promise.resolve(false) : new Promise(resolve => {
    let timer
    const complete = available => {
      clearTimeout(timer)
      video.removeEventListener('loadeddata', loaded)
      video.removeEventListener('error', failed)
      unavailable = !available
      resolve(available)
    }
    const loaded = () => complete(true)
    const failed = () => complete(false)
    video.addEventListener('loadeddata', loaded, { once: true })
    video.addEventListener('error', failed, { once: true })
    timer = setTimeout(failed, 8000)
    if (video.readyState >= 2) complete(true)
  })
  return {
    ready,
    sync(elapsed, playing, exitAt, seek = false) {
      if (disposed || unavailable) return
      const state = portraitState(elapsed, exitAt, video.duration, playing, reduced)
      if (seek || (!requested && state.playing)) {
        // A zero-time seek is also the replay/reset path.
        if (Number.isFinite(video.duration) && Math.abs(video.currentTime - state.position) > .04) video.currentTime = state.position
      }
      if (state.playing && !requested) {
        requested = true
        const attempt = ++generation
        const promise = video.play()
        promise?.catch(() => { if (attempt === generation) requested = false })
      } else if (!state.playing && requested) {
        requested = false
        generation++
        video.pause()
      }
    },
    dispose() {
      disposed = true
      video.pause()
      video.removeAttribute('src')
      video.load()
    },
  }
}
