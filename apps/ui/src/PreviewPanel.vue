<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import BeautyPanel from './BeautyPanel.vue';
import { camera, type CameraInfo } from './camera/camera';
import { FRAME } from './compositor/layout';
import { AI_FONT_MAX, AI_FONT_MIN, hitOverlay, overlay } from './overlay';
import OverlayPanel from './OverlayPanel.vue';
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
const dragging = ref<'label' | 'pip' | null>(null);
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

function point(e: { clientX: number; clientY: number }): { x: number; y: number } {
  const r = host.value!.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

function dragStart(e: PointerEvent): void {
  if (e.button !== 0 || drawn.value !== 'result' || !host.value) return;
  const p = point(e);
  const hit = hitOverlay(p.x, p.y, overlay);
  if (!hit) return;
  dragging.value = hit;
  host.value.setPointerCapture(e.pointerId);
  e.preventDefault();
}

function dragMove(e: PointerEvent): void {
  if (!dragging.value || !host.value) return;
  const p = point(e);
  const x = Math.min(0.98, Math.max(0.02, p.x));
  const y = Math.min(0.98, Math.max(0.02, p.y));
  if (dragging.value === 'label') {
    overlay.aiX = x;
    overlay.aiY = y;
  } else {
    overlay.pipX = Math.min(0.9, Math.max(0.1, p.x));
    overlay.pipY = Math.min(0.9, Math.max(0.1, p.y));
  }
}

function dragEnd(e: PointerEvent): void {
  if (!dragging.value) return;
  if (host.value?.hasPointerCapture(e.pointerId)) host.value.releasePointerCapture(e.pointerId);
  dragging.value = null;
}

function resizeLabel(e: WheelEvent): void {
  if (drawn.value !== 'result' || !host.value) return;
  const p = point(e);
  if (!overlay.aiVisible || !hitOverlay(p.x, p.y, overlay)) return;
  const step = e.deltaY > 0 ? -0.004 : 0.004;
  overlay.aiFontRatio = Math.min(AI_FONT_MAX, Math.max(AI_FONT_MIN, overlay.aiFontRatio + step));
}

onMounted(async () => {
  host.value?.append(compositor.canvas);
  cameras.value = await camera.devices();
});
</script>

<template>
  <section class="preview">
    <div class="monitor">
      <header class="monitor-bar">
        <span class="source" :class="drawn">画面：{{ drawn ? DRAWN[drawn] : '…' }}</span>
        <span>{{ FRAME.width }} × {{ FRAME.height }}</span>
        <button v-if="running" type="button" :disabled="status.kind === 'opening'" @click="camera.close()">关闭摄像头</button>
      </header>
      <div class="viewfinder">
        <div class="frame" :style="{ '--ratio': FRAME.width / FRAME.height }">
          <div
            ref="host"
            class="screen"
            :class="{ editable: drawn === 'result', dragging }"
            @pointerdown="dragStart"
            @pointermove="dragMove"
            @pointerup="dragEnd"
            @pointercancel="dragEnd"
            @wheel.prevent="resizeLabel"
          ></div>
          <div v-if="status.kind !== 'on'" class="standby">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="5" width="14" height="14" rx="3" />
              <path d="M16 10 22 6v12l-6-4" />
            </svg>
            <button type="button" :disabled="running" @click="start">{{ running ? '正在打开…' : '打开摄像头' }}</button>
          </div>
        </div>
      </div>
      <div class="transport">
        <p v-if="status.kind === 'failed' || status.kind === 'lost'" class="camera-error" role="alert">{{ line }}</p>
        <TryonPanel />
        <StatsBar />
        <p v-if="sharedWithHost" class="meta">虚拟摄像头读出：{{ readout ?? '…' }}</p>
      </div>
    </div>
    <aside class="adjustments" aria-label="画面设置">
      <div class="controls">
        <label for="video-source">
          <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <circle cx="12" cy="10" r="8" /><circle cx="12" cy="10" r="3" /><path d="M5 22h14M12 18v4" />
          </svg>
          摄像头
        </label>
        <select id="video-source" v-model="chosen" :disabled="status.kind === 'opening'" @change="choose">
          <option value="">默认摄像头</option>
          <option v-for="(c, i) in choices" :key="c.deviceId" :value="c.deviceId">{{ c.label || `摄像头 ${i + 1}` }}</option>
        </select>
        <span v-if="status.kind !== 'failed' && status.kind !== 'lost'" class="status" role="status">{{ line }}</span>
      </div>
      <BeautyPanel />
      <OverlayPanel />
    </aside>
  </section>
</template>

<style>
.preview {
  display: grid; grid-template-columns: minmax(0, 1fr) var(--rail); height: 100%; gap: var(--gutter);
}
.app.live .preview { grid-template-columns: minmax(0, 1fr); }
.app.live .adjustments { display: none; }
.monitor, .adjustments { min-height: 0; background: var(--bg-panel); border-radius: var(--panel-radius); }
.monitor { display: flex; flex-direction: column; min-height: 375px; padding: 14px; }
.monitor-bar { display: flex; align-items: center; min-height: 32px; gap: 12px; font-size: 12px; color: var(--text-secondary); }
.monitor-bar .source, .monitor-bar button {
  display: flex; align-items: center; gap: 7px; padding: 6px 11px; border-radius: 9px;
  color: var(--text-primary); background: var(--bg-surface);
}
.source::before {
  content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--lamp, var(--text-muted));
}
.source.camera, .source.result { --lamp: var(--success); }
.source.connecting::before { --lamp: var(--warning); animation: connecting 1.3s ease-out infinite; }
@keyframes connecting { from { box-shadow: 0 0 0 0 #f5a52488; } to { box-shadow: 0 0 0 6px transparent; } }
.monitor-bar button { margin-left: auto; border: 0; cursor: pointer; font: inherit; }
.monitor-bar button:hover { background: var(--bg-surface-hover); }
.viewfinder { flex: 1; min-height: 128px; display: grid; place-items: center; container-type: size; margin: 14px 0; }
.frame { position: relative; width: min(100cqw, 100cqh * var(--ratio)); aspect-ratio: var(--ratio); }
.screen, .screen canvas { display: block; width: 100%; height: 100%; border-radius: 10px; background: #000; }
.screen.editable { cursor: grab; touch-action: none; }
.screen.editable.dragging { cursor: grabbing; }
.standby {
  position: absolute; inset: 0; border-radius: 10px; display: grid; place-items: center; align-content: center; gap: 18px;
  background: radial-gradient(circle, #ffffff0b 0.9px, transparent 1px) center / 16px 16px,
    radial-gradient(ellipse at 50% 42%, #332f40 0%, #1a191f 65%, #17171a);
  box-shadow: inset 0 0 0 1px var(--border-default);
}
.standby::before {
  content: ''; position: absolute; inset: 0; border-radius: inherit; border: 2px solid #d1cddd; pointer-events: none;
  mask: linear-gradient(to right, black 26px, transparent 26px calc(100% - 26px), black 0),
    linear-gradient(black 26px, transparent 26px calc(100% - 26px), black 0);
  mask-composite: intersect;
}
.standby svg { width: 56px; height: 56px; padding: 15px; color: #e1d8ff; border-radius: 50%; background: var(--glass-face), #ffffff08; box-shadow: var(--glass-rim); }
.standby button {
  border: 0; padding: 11px 22px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
  background: var(--primary-bg); color: var(--primary-text);
}
@container (max-height: 240px) { .standby svg { display: none; } }
.transport { max-height: 46%; overflow-y: auto; overflow-wrap: anywhere; padding: 10px 8px 0; margin: -10px -8px 0; }
.transport .camera-error { margin: 0 0 8px; color: var(--danger); }
.transport .stats-bar, .transport .meta { margin: 7px 0 0; color: var(--text-muted); font-size: 12px; }
.adjustments { overflow-y: auto; padding: 16px; }
.adjustments .swatches { flex-wrap: wrap; }
.controls { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; padding-bottom: 14px; border-bottom: 1px solid var(--border-default); }
.controls label { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.controls select {
  width: 100%; padding: 9px; border: 1px solid var(--border-subtle); border-radius: 9px;
  background: var(--bg-surface); color: var(--text-primary); font: inherit; text-overflow: ellipsis;
}
.controls .status { color: var(--text-muted); font-size: 12px; overflow-wrap: anywhere; }
@media (max-width: 915px) {
  .preview { grid-template-columns: minmax(0, 1fr); grid-auto-rows: 100% auto; }
  .adjustments { overflow: visible; }
  .app:not(.live) .preview { grid-auto-rows: max(375px, calc(100% - 50px)) auto; }
}
</style>
