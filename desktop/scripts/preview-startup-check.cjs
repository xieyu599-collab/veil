const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

// Runs only on --check, in a real, isolated Electron window. All fixtures and
// captures remain in the same OS temporary directory as the preview build.
module.exports = async (window, output) => {
  assert.equal(window.isVisible(), true, 'Preview must be visible on the desktop')
  const run = source => window.webContents.executeJavaScript(source, true)
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const pause = () => run(`if (document.querySelector('.preview-stage').dataset.playing === 'true') document.querySelector('[data-action="pause"]').click()`)
  const seek = async time => {
    await pause()
    await run(`{
      const slider = document.querySelector('.timeline'); slider.value = ${time};
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }`)
    await wait(70)
    await run(`(async () => {
      const video=document.querySelector('video');
      if (!video.seeking) return;
      await Promise.race([
        new Promise(resolve=>video.addEventListener('seeked',resolve,{once:true})),
        new Promise((_,reject)=>setTimeout(()=>reject(new Error('Video seek timed out')),4000)),
      ]);
    })()`)
  }
  const state = () => run(`({
    phase: document.querySelector('.film').dataset.phase,
    playing: document.querySelector('.preview-stage').dataset.playing,
    complete: document.querySelector('.preview-stage').dataset.complete,
    time: Number(document.querySelector('.timeline').value),
    opacity: Number(getComputedStyle(document.querySelector('.film')).opacity),
    language: document.documentElement.lang,
    title: document.title,
    node: typeof require,
    bridge: typeof window.desktop,
    missingLabels: [...document.querySelectorAll('[data-i18n]')].filter(el => el.textContent.startsWith('startupPreview.')).length,
    brokenImages: [...document.images].filter(img => !img.complete || img.naturalWidth === 0).length,
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    video: (() => {
      const video = document.querySelector('.portrait-video');
      return { time: video.currentTime, paused: video.paused, duration: video.duration,
        ready: video.readyState, width: video.videoWidth, height: video.videoHeight,
        muted: video.muted, controls: video.controls, motion: document.querySelector('.film').dataset.motion,
        transform: getComputedStyle(document.querySelector('.film-portrait')).transform,
        error: video.error?.message || null };
    })(),
  })`)
  const capture = async name => {
    const image = await window.webContents.capturePage()
    await fs.writeFile(path.join(output, `${name}.png`), image.toPNG())
  }
  for (let count = 0; count < 80; count++) {
    if ((await state()).playing === 'true') break
    await wait(100)
  }
  const initial = await state()
  assert.equal(initial.playing, 'true')
  assert.equal(initial.node, 'undefined')
  assert.equal(initial.bridge, 'undefined')
  assert.equal(initial.missingLabels, 0)
  assert.equal(initial.brokenImages, 0)
  assert.equal(initial.video.motion, 'video')
  assert.equal(initial.video.width, 1920)
  assert.equal(initial.video.height, 1080)
  assert.ok(initial.video.duration > 4 && initial.video.duration < 6)
  assert.equal(initial.video.muted, true)
  assert.equal(initial.video.controls, false)
  assert.equal(initial.video.error, null)
  assert.equal(initial.video.paused, true, 'Video should not decode continuously behind the opening')

  await seek(5800)
  assert.equal((await state()).phase, 'particles')
  const contourState = () => run('window.__CO_WORKER_CONTOUR_PREVIEW__.stats()')
  assert.equal((await contourState()).mode, 'clear')
  assert.equal((await contourState()).renderer, 'webgl', JSON.stringify(await contourState()))
  assert.ok((await contourState()).draws > 0)
  await capture('01-clear-particles')
  await click('[data-action="particles"]')
  assert.equal((await state()).playing, 'false')
  const compareTime = (await state()).time
  const clearDetail = await contourState()
  await capture('clarity-clear')
  await click('[data-clarity="current"]')
  const currentDetail = await contourState()
  assert.equal((await state()).time, compareTime, 'Detail switching must preserve the timeline position')
  assert.equal(currentDetail.mode, 'current')
  assert.ok(currentDetail.width <= 1280 && currentDetail.height <= 720)
  await wait(100)
  await capture('clarity-current')
  await click('[data-clarity="clear"]')
  assert.equal((await state()).time, compareTime)
  assert.equal((await state()).playing, 'false')
  assert.ok(clearDetail.width >= currentDetail.width && clearDetail.height >= currentDetail.height)
  assert.ok(clearDetail.width <= 1920 && clearDetail.height <= 1080)
  await wait(100)
  await capture('clarity-clear-restored')
  // Inspect the actual compositor styles through the overlap, including a
  // backwards seek. Early particles stay intact; warmth releases gradually.
  const revealState = () => run(`(() => {
    const opacity = selector => Number(getComputedStyle(document.querySelector(selector)).opacity);
    return {portrait:opacity('.film-portrait'),particles:opacity('.film-contours'),
      tone:opacity('.portrait-tone'),filter:getComputedStyle(document.querySelector('video')).filter};
  })()`)
  await seek(6500)
  const beforeReveal = await revealState()
  assert.equal(beforeReveal.portrait, 0)
  assert.equal(beforeReveal.particles, 1)
  const reveal = []
  for (const time of [7000, 7430, 7900, 8300, 8680]) {
    await seek(time)
    reveal.push({time, ...await revealState()})
    await capture(`reveal-${time}`)
  }
  assert.ok(reveal[0].portrait > 0 && reveal[0].portrait < .15)
  assert.equal(reveal[0].particles, 1)
  assert.ok(reveal[1].portrait > .3 && reveal[1].portrait < .85)
  assert.ok(reveal[1].particles > .5 && reveal[1].tone > .4)
  assert.equal(reveal.at(-1).portrait, 1)
  assert.equal(reveal.at(-1).particles, 0)
  assert.equal(reveal.at(-1).tone, 0)
  for (let index = 1; index < reveal.length; index++) {
    assert.ok(reveal[index].portrait >= reveal[index-1].portrait)
    assert.ok(reveal[index].particles <= reveal[index-1].particles)
    assert.ok(reveal[index].tone <= reveal[index-1].tone)
  }
  assert.ok(reveal.every(sample => sample.filter === 'none'))
  await seek(7000)
  const restoredReveal = await revealState()
  assert.ok(Math.abs(restoredReveal.portrait-reveal[0].portrait)<.001)
  assert.ok(Math.abs(restoredReveal.tone-reveal[0].tone)<.001)
  await seek(7430)
  const finalContours = await contourState()
  await seek(5800)
  await seek(7900)
  assert.equal((await contourState()).arrival, finalContours.arrival,
    'Seeking directly into the late dissolve must restore the final contour geometry')
  assert.ok((await contourState()).draws > finalContours.draws)
  await seek(10100)
  assert.equal((await state()).video.transform, 'none', 'Portrait framing must stay fixed')
  assert.ok(Math.abs((await state()).video.time - 2.92) < .04)
  await capture('02-portrait')
  await click('[data-action="extension"]')
  assert.equal((await state()).phase, 'extension')
  await seek(12700)
  await capture('03-portrait-motion')
  await seek(16700)
  assert.equal((await state()).phase, 'extension')
  assert.equal(await run(`document.querySelector('.film-brand') === null`), true)
  await capture('04-portrait-no-brand-overlay')

  // Inspect actual decoded pixels, rather than assuming a moving video clock
  // means the authored portrait itself changes.
  await seek(8680)
  await run(`window.__portraitFrame = (() => {
    const canvas = document.createElement('canvas'); canvas.width=1280; canvas.height=720;
    const context = canvas.getContext('2d', {willReadFrequently:true});
    context.drawImage(document.querySelector('video'),0,0,1280,720);
    return context.getImageData(0,0,1280,720).data;
  })()`)
  await seek(11680)
  const decodedMotion = await run(`(() => {
    const canvas = document.createElement('canvas'); canvas.width=1280; canvas.height=720;
    const context = canvas.getContext('2d', {willReadFrequently:true});
    context.drawImage(document.querySelector('video'),0,0,1280,720);
    const next=context.getImageData(0,0,1280,720).data, previous=window.__portraitFrame;
    const difference=(x0,y0,x1,y1)=>{
      let sum=0,count=0;
      for(let y=y0;y<y1;y+=2)for(let x=x0;x<x1;x+=2){
        const offset=(y*1280+x)*4;
        for(let c=0;c<3;c++){sum+=Math.abs(next[offset+c]-previous[offset+c]);count++;}
      } return sum/count;
    };
    return {hair:difference(780,180,960,570),leftHair:difference(210,310,325,570),
      crown:difference(300,40,750,80),leftTips:difference(250,530,440,620),
      flyaway:difference(945,300,1210,540),face:difference(480,330,610,440),
      eyes:difference(405,258,465,290),body:difference(450,650,680,690),background:difference(1080,40,1220,150)};
  })()`)
  assert.ok(decodedMotion.hair > .3, 'Hair pixels must actually move')
  assert.ok(decodedMotion.leftHair > 3, 'Left-hand hair must visibly sway')
  assert.ok(decodedMotion.crown > 1, 'Crown must follow the continuous wind')
  assert.ok(decodedMotion.leftTips > 3, 'Lower hair must follow through with the wind')
  assert.ok(decodedMotion.flyaway > 1, 'Long right-hand strands must visibly move')
  // This is the user's generated clip, not the old masked still animation.
  // Preserve its performance; record face/body differences as diagnostics
  // rather than claiming the source has mathematically stationary pixels.
  assert.ok(decodedMotion.background < decodedMotion.hair * .4, 'Background must stay fixed')
  const beforePlay = (await state()).video.time
  await click('[data-action="pause"]')
  await wait(300)
  const movingVideo = (await state()).video
  assert.equal(movingVideo.paused, false)
  const advanced = (movingVideo.time - beforePlay + movingVideo.duration) % movingVideo.duration
  assert.ok(advanced > .15 && advanced < 1.5, `Video clock must advance, including across a loop: ${advanced}`)
  await pause()
  const frozenTime = (await state()).video.time
  await wait(150)
  assert.equal((await state()).video.time, frozenTime)

  await click('[data-duration="30"]')
  await seek(7180 + (initial.video.duration - .1) * 1000)
  await click('[data-action="pause"]')
  await wait(900)
  const looped = (await state()).video
  assert.equal(looped.paused, false)
  assert.ok(looped.time < 1.5, `Native video must loop without an end-frame hold: ${JSON.stringify(looped)}`)
  await pause()

  for (const seconds of [12, 18, 30]) {
    await click(`[data-duration="${seconds}"]`)
    await seek(seconds * 1000 - 30)
    assert.equal((await state()).complete, 'false')
    await seek(seconds * 1000 + 800)
    const middle = await state()
    assert.equal(middle.phase, 'enter', `Crossfade at ${seconds}s: ${JSON.stringify(middle)}`)
    assert.ok(middle.opacity > .3 && middle.opacity < .7)
    if (seconds === 12) await capture('05-crossfade')
    await seek(seconds * 1000 + 950)
    assert.equal((await state()).complete, 'true')
  }
  await capture('06-workspace')
  await click('[data-action="replay"]')
  await wait(140)
  assert.equal((await state()).phase, 'intro')
  await pause()
  const paused = (await state()).time
  await wait(150)
  assert.equal((await state()).time, paused)
  await click('[data-action="locale"]')
  assert.equal((await state()).language, 'en')
  assert.equal((await state()).missingLabels, 0)
  await click('[data-action="locale"]')
  window.setSize(720, 650)
  await wait(150)
  assert.equal((await state()).width, (await state()).viewport)
  window.setSize(1300, 900)
  await wait(150)

  // Observe a complete particle interval and native video playback in real time.
  await click('[data-duration="18"]')
  await seek(4180)
  await run(`window.__previewPerf = { gaps: [], tasks: [] };
    window.__previewObserver = new PerformanceObserver(list => {
      window.__previewPerf.tasks.push(...list.getEntries().map(entry => entry.duration));
    }); window.__previewObserver.observe({type:'longtask'});
    window.__previewLast = performance.now();
    window.__previewSample = now => {
      window.__previewPerf.gaps.push(now-window.__previewLast); window.__previewLast=now;
      window.__previewSampleId=requestAnimationFrame(window.__previewSample);
    }; window.__previewSampleId=requestAnimationFrame(window.__previewSample);`)
  await click('[data-action="pause"]')
  await wait(4700)
  await pause()
  const performance = await run(`cancelAnimationFrame(window.__previewSampleId);
    window.__previewObserver.disconnect(); window.__previewPerf`)
  const gaps = performance.gaps.slice(3).sort((a, b) => a - b)
  await seek(11700)
  await click('[data-action="pause"]')
  await wait(700)
  const playbackQuality = await run(`(() => {
    const video=document.querySelector('video'), quality=video.getVideoPlaybackQuality();
    return {frames:quality.totalVideoFrames,dropped:quality.droppedVideoFrames,paused:video.paused};
  })()`)
  // Measure uninterrupted playback separately from the preceding seeks.
  await wait(3000)
  const steadyPlayback = await run(`(() => {
    const quality=document.querySelector('video').getVideoPlaybackQuality();
    return {frames:quality.totalVideoFrames-${playbackQuality.frames},
      dropped:quality.droppedVideoFrames-${playbackQuality.dropped}};
  })()`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await wait(70)
  assert.equal((await state()).playing, 'false')
  const result = {
    passed: true, scenarios: [12, 18, 30], checks: ['unchanged contour geometry', 'same-time clarity switch', 'bounded 1080p contour layer', 'hardware WebGL', 'gradual portrait and warmth reveal', 'late dissolve seek', 'imported 1080p clip', 'hair motion pixels', 'no video controls', 'muted playback', 'fixed portrait container', 'native video loop', 'readiness gating', '300ms crossfade', 'seek', 'pause', 'replay', 'Escape', 'localization', 'responsive layout', 'no Node or preload'],
    particleRaf: { samples: gaps.length, averageMs: gaps.reduce((a,b) => a+b, 0) / gaps.length, p95Ms: gaps[Math.floor(gaps.length * .95)], maximumMs: gaps.at(-1), longTasksMs: performance.tasks },
    contourComparison: {current:currentDetail, clear:clearDetail, final:await contourState()},
    reveal, decodedMotion, playbackQuality, steadyPlayback,
    artifacts: output,
  }
  await fs.writeFile(path.join(output, 'check.json'), JSON.stringify(result, null, 2))
  return result
}
