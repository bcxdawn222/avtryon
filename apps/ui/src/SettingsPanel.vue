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
.settings { max-width: 720px; }
.settings h2 { margin: 0 0 8px; font-size: 20px; }
.settings .revoke { padding: 6px 18px; border: 1px solid #f28b82; border-radius: 6px; background: none; color: #f28b82; font: inherit; cursor: pointer; }
.settings .note { margin: 8px 0 0; color: #9aa0a6; font-size: 13px; }
</style>
