<script setup lang="ts">
const version = __UI_VERSION__;
defineProps<{ checking: boolean; message: string }>();
defineEmits<{ check: [] }>();
</script>

<template>
  <section class="about">
    <h2><img src="./assets/avtryon.svg" alt="" width="36" height="36" />关于 幻映 Live</h2>
    <p>实时换装客户端 v{{ version }}</p>
    <div class="update">
      <button type="button" :disabled="checking" @click="$emit('check')">{{ checking ? '正在检查…' : '检查更新' }}</button>
      <span v-if="message" class="msg" role="status">{{ message }}</span>
    </div>
  </section>
</template>

<style scoped>
.about { max-width: 720px; padding: var(--space-5) var(--space-6); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); background: var(--bg-panel); }
.about h2 { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; font-size: 18px; font-weight: 600; }
.about p { margin: 0; color: var(--text-primary); }
.update { display: flex; align-items: center; gap: 10px; margin-top: 16px; }
.update button { padding: 6px 14px; border: 1px solid var(--border-default); border-radius: var(--radius-sm); background: var(--bg-surface); color: var(--text-primary); font: inherit; cursor: pointer; }
.update button:disabled { opacity: 0.5; cursor: default; }
.msg { color: var(--text-secondary); font-size: 13px; }
</style>
