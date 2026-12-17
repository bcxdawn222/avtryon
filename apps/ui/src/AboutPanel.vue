<script setup lang="ts">
// About: the version and what the AI label means. No open-source list here (owner 2026-12-17); the notices ship as
// THIRD-PARTY-NOTICES.txt next to the program.
const version = __UI_VERSION__;
</script>

<template>
  <section class="about">
    <h2>关于 avtryon</h2>
    <p>实时换装客户端 v{{ version }}</p>

    <h3>AI 合成标识</h3>
    <p>avtryon 发给其他软件的每一帧画面，右上角都带「AI 合成」字样。标识由软件直接画进画面，对方在会议或直播里能看到。</p>
  </section>
</template>

<style scoped>
.about { max-width: 720px; }
.about h2 { margin: 0 0 6px; font-size: 16px; font-weight: 600; }
.about h3 { margin: 20px 0 6px; font-size: 13px; font-weight: 600; color: var(--text-secondary); }
.about p { margin: 0; color: var(--text-primary); }
</style>
