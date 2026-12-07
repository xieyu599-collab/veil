(() => {
'use strict'
const root=document.querySelector('.startup'),video=document.querySelector('.startup-video')
const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true
const copy={zh:{status:'正在读取本地工作台…',skip:'进入工作台',waiting:'正在准备本地工作台…'},en:{status:'Reading your local workspace…',skip:'Enter workspace',waiting:'Preparing your local workspace…'}}
let locale=(navigator.language||'zh').startsWith('zh')?'zh':'en',started=false,finished=false,disposed=false,timer,leaveTimer
let resolveCompleted
const completed=new Promise(resolve=>{resolveCompleted=resolve})
function setLocale(value){if(!copy[value])return false;locale=value;document.documentElement.lang=value;document.querySelector('.startup-skip').textContent=copy[value].skip;document.querySelector('.startup-status').textContent=copy[value][root.dataset.phase==='waiting'?'waiting':'status'];return true}
function finish(){if(finished||disposed)return;finished=true;clearTimeout(timer);resolveCompleted(true)}
function showWaiting(){root.dataset.phase='waiting';setLocale(locale)}
function fallback(){root.dataset.video='fallback';document.querySelector('.startup-poster').src='./startup/veil-poster.webp';video.pause?.();finish()}
async function prepare(){setLocale(locale);video.muted=true;return true}
function start(){if(started||disposed)return false;started=true;root.dataset.phase='intro';root.dataset.started='true';if(reduced){fallback();return true}timer=setTimeout(finish,1800);try{Promise.resolve(video.play()).catch(fallback)}catch{fallback()}return true}
video.addEventListener('playing',()=>{if(!disposed)root.dataset.video='playing'})
video.addEventListener('ended',()=>{video.pause?.();finish()})
video.addEventListener('error',fallback)
async function leave(){finish();root.dataset.leaving='true';root.style.opacity='0';if(!reduced)await new Promise(resolve=>{leaveTimer=setTimeout(resolve,350)});video.pause?.();root.dataset.leaving='done'}
function dispose(){disposed=true;clearTimeout(timer);clearTimeout(leaveTimer);video.pause?.()}
document.querySelector('.startup-skip').addEventListener('click',finish)
window.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();finish()}})
window.addEventListener('pagehide',dispose,{once:true})
window.__CO_WORKER_STARTUP__=Object.freeze({prepare,start,completed,closing:completed,setLocale,showWaiting,leave})
})()
