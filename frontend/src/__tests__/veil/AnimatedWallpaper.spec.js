import {mount} from '@vue/test-utils'
import {expect,it} from 'vitest'
import Wallpaper from '../../components/AnimatedWallpaper.vue'
import source from '../../components/AnimatedWallpaper.vue?raw'
import {compileStyle,parse} from '@vue/compiler-sfc'
it('keeps the veil static and switches intensity by view without animation loops',async()=>{
 const wrapper=mount(Wallpaper,{props:{src:'./startup/veil-background.webp',view:'home'}})
 expect(wrapper.get('img').attributes('src')).toContain('veil-background.webp')
 expect(wrapper.find('video,canvas,.wallpaper-light').exists()).toBe(false)
 expect(wrapper.attributes('aria-hidden')).toBe('true')
 await wrapper.setProps({view:'conversation'})
 expect(wrapper.attributes('data-view')).toBe('conversation')
 wrapper.unmount()
})
it('keeps the workspace opaque when the compiled light-theme wallpaper style is applied',()=>{
 const {descriptor}=parse(source)
 const compiled=compileStyle({source:descriptor.styles[0].content,id:'data-v-wallpaper-test',scoped:true})
 expect(compiled.errors).toEqual([])
 const style=document.createElement('style'),shell=document.createElement('main')
 style.textContent=compiled.code
 shell.className='app-shell';shell.dataset.theme='light'
 shell.innerHTML='<div class="animated-wallpaper" data-v-wallpaper-test></div>'
 document.head.append(style);document.body.append(shell)
 try {
  expect(getComputedStyle(shell).opacity).not.toBe('0.08')
  expect(getComputedStyle(shell.firstElementChild).opacity).toBe('0.08')
 } finally {style.remove();shell.remove()}
})
