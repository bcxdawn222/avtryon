<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import BeautyPanel from './BeautyPanel.vue';
import { camera, type CameraInfo } from './camera/camera';
import { FRAME } from './compositor/layout';
import { inHost } from './host';
import { compositor, drawn, readout, sharedWithHost } from './output';
import StatsBar from './tryon/StatsBar.vue';
import TryonPanel from './tryon/TryonPanel.vue';

// Local preview of exactly what other apps receive: the output compositor's canvas.
const REMEMBERED = 'avtryon.camera';
const DRAWN = { camera: '摄像头', result: '换装画面', test: '测试卡', connecting: '连接卡', paused: '暂停卡' } as const;
const FAILED = {
  denied: '没有拿到摄像头权限。',
  notFound: '没有找到可用的摄像头（avtryon Camera 是输出，不能当输入）。',
  busy: '摄像头打不开，可能正被别的软件占用，关掉它再试。',
  other: '摄像头打不开。',
} as const;

const host = ref<HTMLDivElement>();
const cameras = ref<CameraInfo[]>([]);
const chosen = ref(localStorage.getItem(REMEMBERED) ?? '');
const status = camera.status;
const running = computed(() => status.value.kind === 'on' || status.value.kind === 'opening');
// Before the first open the browser hides device ids and names, so only the default entry is offered.
const choices = computed(() => cameras.value.filter((c) => c.deviceId));

const line = computed(() => {
  const s = status.value;
  switch (s.kind) {
    case 'off':
      return '摄像头没开，对方看到的是暂停卡。';
    case 'opening':
      return '正在打开摄像头…';
    case 'on':
      return `正在使用：${s.label || '摄像头'}`;
    case 'failed':
      return FAILED[s.reason];
    case 'lost':
      return `摄像头断开了（${s.label || '摄像头'}），插好后点「打开摄像头」。`;
  }
});

async function start(): Promise<void> {
  await camera.open(chosen.value || undefined);
  const s = status.value;
  if (s.kind === 'on' && s.deviceId) {
    chosen.value = s.deviceId;
    localStorage.setItem(REMEMBERED, s.deviceId);
  }
  cameras.value = await camera.devices();
}

function choose(): void {
  localStorage.setItem(REMEMBERED, chosen.value);
  if (running.value) void start();
}

onMounted(async () => {
  host.value?.append(compositor.canvas);
  cameras.value = await camera.devices();
});
</script>

<template>
  <section class="preview">
    <div class="controls">
      <select v-model="chosen" :disabled="status.kind === 'opening'" aria-label="摄像头" @change="choose">
        <option value="">默认摄像头</option>
        <option v-for="(c, i) in choices" :key="c.deviceId" :value="c.deviceId">{{ c.label || `摄像头 ${i + 1}` }}</option>
      </select>
      <button v-if="!running" class="primary" @click="start">打开摄像头</button>
      <button v-else :disabled="status.kind === 'opening'" @click="camera.close()">关闭摄像头</button>
      <span class="status" role="status">{{ line }}</span>
    </div>
    <div ref="host" class="screen"></div>
    <TryonPanel />
    <BeautyPanel />
    <StatsBar />
    <p v-if="!inHost()" class="web-note" role="note">
      网页版没有 avtryon Camera。直播时可以在 OBS 里用「窗口采集」抓这个页面；要在腾讯会议、微信、抖音直播伴侣里直接选摄像头，请用
      <a href="https://github.com/bcxdawn222/avtryon/releases/latest" target="_blank" rel="noopener noreferrer">桌面版</a>。
    </p>
    <p class="meta">
      对方看到的画面 · {{ FRAME.width }}×{{ FRAME.height }} · 30fps · 画面：{{ drawn ? DRAWN[drawn] : '…' }} ·
      {{ sharedWithHost ? `已送往虚拟摄像头，读出：${readout ?? '…'}` : '只在本页预览（没有宿主）' }}
    </p>
  </section>
</template>

<style>
.web-note { margin: 8px 0 0; padding: 8px 10px; border: 1px solid var(--border-default); border-radius: var(--radius-sm); background: var(--bg-surface); color: var(--text-secondary); font-size: 12px; }
.web-note a { color: var(--text-primary); }
.preview { min-width: 0; }
.controls { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.controls select, .controls button { padding: 6px 12px; border: 1px solid var(--border-default); border-radius: 6px; background: var(--bg-surface); color: var(--text-primary); font: inherit; }
.controls button { cursor: pointer; }
.controls button.primary { border-color: var(--accent); color: var(--accent); }
.controls button:disabled, .controls select:disabled { opacity: 0.5; cursor: default; }
.controls .status { color: var(--text-secondary); font-size: 13px; }
.screen canvas { display: block; width: 100%; height: auto; border-radius: 8px; background: #000; }
.meta { margin: 8px 0 0; color: var(--text-secondary); font-size: 13px; }
</style>
