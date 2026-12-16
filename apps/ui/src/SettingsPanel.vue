<script setup lang="ts">
import { computed } from 'vue';
import { consent } from './consent/consent';

const state = computed(() => consent.state.value);
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false });
</script>

<template>
  <section class="settings">
    <h2>同意与隐私</h2>
    <template v-if="state.kind === 'granted'">
      <p>已同意服务协议、隐私政策和人脸信息单独同意。协议版本 {{ state.record.version }}，同意时间 {{ when(state.record.acceptedAt) }}。</p>
      <button class="revoke" @click="consent.revoke()">撤回同意</button>
      <p class="note">撤回后摄像头立即关闭，再次使用要重新同意。</p>
    </template>
    <p v-else>还没有同意，摄像头不会打开。到「画面」页阅读并同意后才能使用。</p>
  </section>
</template>

<style>
.settings {
  max-width: 720px;
  padding: var(--space-5) var(--space-6);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}

.settings h2 {
  margin: 0 0 var(--space-3);
  font-size: 20px;
  font-weight: 600;
  color: var(--text-primary);
}

.settings p {
  margin: 0 0 var(--space-4);
  color: var(--text-secondary);
  line-height: 1.6;
}

.settings .revoke {
  padding: 8px 18px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}

.settings .revoke:hover {
  border-color: transparent;
  background: var(--danger-bg);
  color: var(--danger-text);
}

.settings .note {
  margin: var(--space-3) 0 0;
  color: var(--text-muted);
  font-size: 13px;
}
</style>
