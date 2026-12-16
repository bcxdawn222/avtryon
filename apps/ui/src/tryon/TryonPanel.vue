<script setup lang="ts">
import { computed } from 'vue';
import { camera } from '../camera/camera';
import { consent } from '../consent/consent';
import { api } from './api';
import { chosen, refresh } from './library';
import { showOriginalOnDrop, tryon } from './tryon';

// Start and stop under the preview; what to become is chosen in the left column (LibraryPanel).

const status = tryon.status;
const cameraOn = computed(() => camera.status.value.kind === 'on');
const running = computed(() => status.value.kind === 'starting' || status.value.kind === 'on');

const line = computed(() => {
  const s = status.value;
  if (s.kind === 'starting') return `正在连接换装服务（${s.look.name}），对方看到的是连接卡。`;
  if (s.kind === 'on' && s.fresh) return `正在实时生成：${s.look.name}`;
  if (s.kind === 'on') return `生成画面卡住了，对方暂时看到${showOriginalOnDrop.value ? '带标识的原画' : '暂停卡'}。`;
  if (s.kind === 'failed') return s.message;
  if (!cameraOn.value) return '先打开摄像头，才能开始实时生成。';
  if (!api.signedIn.value) return '在左边登录、选一个素材，再开始实时生成。';
  if (!chosen.value) return '在左边选一个素材。';
  return `已选：${chosen.value.name}。没在生成，对方看到的是摄像头原画。`;
});

async function start(): Promise<void> {
  const grant = consent.grant();
  const look = chosen.value;
  if (!grant || !look) return;
  await tryon.start(grant, look);
  void refresh();
}

function stop(): void {
  tryon.stop();
  void refresh();
}
</script>

<template>
  <section class="tryon">
    <div class="row">
      <button v-if="!running" class="primary" type="button" :disabled="!cameraOn || !chosen || !api.signedIn.value" @click="start">开始实时生成</button>
      <button v-else type="button" @click="stop">结束实时生成</button>
      <label class="muted"><input v-model="showOriginalOnDrop" type="checkbox" /> 断线时显示原画（会露出原来的衣服）</label>
    </div>
    <p class="line" role="status" aria-live="polite">{{ line }}</p>
  </section>
</template>

<style>
.tryon { margin-top: 12px; padding: 10px 14px; border: 1px solid #3c4043; border-radius: 8px; background: #16181d; }
.tryon .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 6px; }
.tryon button { padding: 8px 18px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
.tryon button.primary { border-color: #8ab4f8; background: #1f3a5f; color: #e6e6e6; }
.tryon button:disabled { opacity: 0.5; cursor: default; }
.tryon .muted { color: #9aa0a6; font-size: 13px; }
.tryon .line { margin: 0; color: #9aa0a6; font-size: 13px; }
</style>
