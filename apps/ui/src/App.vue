<script setup lang="ts">
import PreviewPanel from './PreviewPanel.vue';
import { inHost } from './host';

const version = __UI_VERSION__;
const where = inHost() ? '已在宿主窗口中运行' : '浏览器预览（没有宿主）';
</script>

<template>
  <main>
    <h1>avtryon</h1>
    <p>实时换装客户端 · 骨架 v{{ version }}</p>
    <p class="where">{{ where }}</p>
    <PreviewPanel />
  </main>
</template>

<style>
body { margin: 0; background: #101114; color: #e6e6e6; font: 15px/1.6 system-ui, 'Microsoft YaHei', sans-serif; }
main { padding: 48px; }
h1 { margin: 0 0 8px; font-size: 28px; }
.where { color: #8ab4f8; }
</style>
