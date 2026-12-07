import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {afterEach,expect,it,vi} from 'vitest'
const html=readFileSync('public/startup.html','utf8'),script=readFileSync('public/startup.js','utf8')
let dom
function setup({reduced=false,reject=false}={}){
 vi.useFakeTimers()
 dom=new JSDOM(html,{runScripts:'outside-only',url:'http://localhost/startup.html'})
 const w=dom.window
 w.setTimeout=setTimeout;w.clearTimeout=clearTimeout
 w.matchMedia=()=>({matches:reduced})
 w.HTMLMediaElement.prototype.play=vi.fn(()=>reject?Promise.reject(Error('decode')):Promise.resolve())
 w.HTMLMediaElement.prototype.pause=vi.fn()
 w.eval(script)
 return {api:w.__CO_WORKER_STARTUP__,root:w.document.querySelector('.startup'),video:w.document.querySelector('video'),w}
}
afterEach(()=>{dom?.window.dispatchEvent(new dom.window.Event('pagehide'));dom?.window.close();vi.useRealTimers()})
it('uses one muted non-looping video without particles, WebGL or a portrait',()=>{
 const {video,w}=setup()
 expect(video.getAttribute('src')).toContain('veil-startup.mp4')
 expect(video.hasAttribute('loop')).toBe(false)
 expect(w.document.querySelector('canvas,.startup-portrait,.startup-orbit')).toBeNull()
 expect(w.document.querySelectorAll('.startup-brand svg path')).toHaveLength(3)
 expect(w.document.querySelector('.startup-title').textContent).toBe('Veil')
})
it('allows handoff after the logo has assembled without forcing the whole video to play',async()=>{
 const {api}=setup();await api.prepare();expect(api.start()).toBe(true);expect(api.start()).toBe(false)
 let ready=false;api.completed.then(()=>{ready=true})
 await vi.advanceTimersByTimeAsync(1799);expect(ready).toBe(false)
 await vi.advanceTimersByTimeAsync(1);expect(ready).toBe(true)
})
it('holds the resolved video frame while waiting for local content instead of looping',async()=>{
 const {api,video,root,w}=setup();await api.prepare();api.start()
 video.dispatchEvent(new w.Event('playing'));video.dispatchEvent(new w.Event('ended'))
 await api.completed;api.showWaiting()
 expect(root.dataset.phase).toBe('waiting');expect(root.dataset.video).toBe('playing')
 expect(video.pause).toHaveBeenCalled()
})
it.each([{reduced:true},{reject:true}])('offers a static brand fallback: %j',async options=>{
 const {api,root,w}=setup(options);await api.prepare();api.start();await Promise.resolve();await api.completed
 expect(root.dataset.video).toBe('fallback')
 expect(w.document.querySelector('.startup-poster').getAttribute('src')).toContain('veil-poster.webp')
})
it('supports English copy and Escape without allowing the page to navigate',async()=>{
 const {api,w}=setup();await api.prepare();api.setLocale('en');api.start()
 expect(w.document.querySelector('.startup-status').textContent).toContain('local workspace')
 w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',cancelable:true}));await api.completed
})
it('fades into the workspace and pauses the decoder on handoff',async()=>{
 const {api,video,root}=setup();api.start();const leave=api.leave();await vi.advanceTimersByTimeAsync(350);await leave
 expect(root.dataset.leaving).toBe('done');expect(video.pause).toHaveBeenCalled()
})
