<script setup lang="ts">
// About: the app name and version.
const version = __UI_VERSION__;
</script>

<template>
  <section class="about">
    <h2>关于 avtryon</h2>
    <p>实时换装客户端 v{{ version }}</p>
  </section>
</template>

<style scoped>
.about { max-width: 720px; }
.about h2 { margin: 0 0 6px; font-size: 16px; font-weight: 600; }
.about p { margin: 0; color: var(--text-primary); }
</style>
