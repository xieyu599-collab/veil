<template>
  <div class="animated-wallpaper is-paused" :data-view="view" aria-hidden="true">
    <img class="animated-wallpaper-image" :src="src" alt="" />
  </div>
</template>
<script setup>
defineProps({src:{type:String,required:true},view:{type:String,default:'home'}})
</script>
<style scoped>
.animated-wallpaper{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none;opacity:.55}
.animated-wallpaper[data-view="home"]{opacity:1}
.animated-wallpaper-image{width:100%;height:100%;object-fit:cover;object-position:center}
.animated-wallpaper::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,#10100f30,#10100f08)}
.animated-wallpaper:not([data-view="home"])::after{background:#10100f38}
:global(.app-shell[data-theme="light"] .animated-wallpaper){opacity:.08}
</style>
