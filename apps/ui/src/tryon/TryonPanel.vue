<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { camera } from '../camera/camera';
import { api } from './api';
import { checkStartBalance } from './guard';
import { chosen, me, refresh } from './library';
import { recordError, recording, recordingMs, startRecording, stopRecording } from '../recording';
import SessionGuard from './SessionGuard.vue';
import { showOriginalOnDrop, tryon } from './tryon';

// Start and stop under the preview; what to become is chosen in the left column (LibraryPanel).

const status = tryon.status;
const cameraOn = computed(() => camera.status.value.kind === 'on');
const running = computed(() => status.value.kind === 'starting' || status.value.kind === 'on');
const checking = ref(false);
const startBlocked = ref<string | null>(null);

const line = computed(() => {
  const s = status.value;
  if (s.kind === 'starting') return `正在连接换装服务（${s.look.name}），对方看到的是连接卡。`;
  if (s.kind === 'on' && s.fresh) return `正在实时生成：${s.look.name} · ${tryon.model.value}`;
  if (s.kind === 'on') return `生成画面卡住了，对方暂时看到${showOriginalOnDrop.value ? '摄像头原画' : '暂停卡'}。`;
  if (s.kind === 'failed') return `${s.message}（对方看到的是${showOriginalOnDrop.value ? '摄像头原画' : '暂停卡'}）`;
  if (s.paused) return '画面已暂停，重新开始生成后恢复。';
  if (!cameraOn.value) return '先打开摄像头，才能开始实时生成。';
  if (!api.signedIn.value) return '在左边登录、选一个素材，再开始实时生成。';
  if (!chosen.value) return '在左边选一个素材。';
  return `已选：${chosen.value.name}。没在生成，对方看到的是摄像头原画。`;
});

watch([api.signedIn, running], ([signedIn, isRunning]) => {
  if (!signedIn || isRunning) startBlocked.value = null;
});

async function start(): Promise<void> {
  const look = chosen.value;
  if (!look || checking.value) return;
  startBlocked.value = null;
  checking.value = true;
  let balanceMs: number | null = me.value?.balanceMs ?? null;
  try {
    const fresh = await api.me();
    me.value = fresh;
    balanceMs = fresh.balanceMs;
  } catch {
    // Fall back to the cached balance if /me is temporarily unreachable.
  } finally {
    checking.value = false;
  }
  if (!cameraOn.value || !api.signedIn.value || !chosen.value) return;
  const check = checkStartBalance(balanceMs);
  if (!check.allowed) {
    startBlocked.value = check.message;
    return;
  }
  await tryon.start(chosen.value);
  void refresh();
}

function stop(): void {
  tryon.stop();
  void refresh();
}

const clock = computed(() => {
  const s = Math.floor(recordingMs.value / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
});
</script>

<template>
  <section class="tryon">
    <div class="row">
      <button v-if="!running" class="primary" type="button" :disabled="!cameraOn || !chosen || !api.signedIn.value || checking" @click="start">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M8 5.5v13l11-6.5-11-6.5Z" />
        </svg>
        <span>开始实时生成</span>
      </button>
      <button v-else class="danger" type="button" @click="stop">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="2" />
        </svg>
        <span>结束实时生成</span>
      </button>
      <button type="button" class="record" :class="{ on: recording }" @click="recording ? stopRecording() : startRecording()">
        <span class="record-dot" aria-hidden="true" />
        <span>{{ recording ? `录制中 ${clock} · 停止` : '录制画面' }}</span>
      </button>
      <label class="muted"><input v-model="showOriginalOnDrop" type="checkbox" /> 断线时显示原画（会露出原来的衣服）</label>
    </div>
    <p class="line" role="status" aria-live="polite">
      <span
        class="status-dot"
        :class="{
          live: status.kind === 'on' && status.fresh,
          warn: status.kind === 'starting' || (status.kind === 'on' && !status.fresh),
          err: status.kind === 'failed',
        }"
        aria-hidden="true"
      />
      <span>{{ line }}</span>
    </p>
    <SessionGuard :start-blocked="startBlocked" />
    <p v-if="recordError" class="record-error" role="alert">{{ recordError }}</p>
  </section>
</template>

<style>
.tryon {
  font-variant-numeric: tabular-nums;
}

.tryon .row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 5px 3px var(--space-3);
}

.tryon .row button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 10px 14px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.tryon .row button:first-child { flex: 1; }
.tryon .row button.danger {
  border-color: rgba(255, 255, 255, 0.12);
  background: var(--danger-bg);
  color: var(--danger-text);
}

.tryon button.danger:hover:not(:disabled) {
  background: var(--danger-hover);
  box-shadow: none;
}

.tryon button.danger:active:not(:disabled) {
  background: var(--danger-active);
}

.tryon .row button.record { padding: 10px 14px; font-size: 13px; }
.tryon button.record .record-dot { width: 8px; height: 8px; border-radius: 50%; background: #ff625b; box-shadow: 0 0 0 2px #38383c, 0 0 0 3px #fffc; margin-right: 3px; }
.tryon button.record.on .record-dot { animation: recpulse 1s ease-in-out infinite; }
.tryon .record-error { margin: 8px 0 0; color: var(--danger); font-size: 12px; }
@keyframes recpulse { 50% { opacity: 0.25; } }

.tryon .row button:disabled {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  box-shadow: none;
  opacity: 0.7;
  cursor: not-allowed;
  transform: none;
}

.tryon .muted {
  width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.tryon .line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 13px;
}

.tryon .status-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  flex-shrink: 0;
  background: var(--text-muted);
}

.tryon .status-dot.live {
  background: var(--success);
  box-shadow: none;
}

.tryon .status-dot.warn {
  background: var(--warning);
}

.tryon .status-dot.err {
  background: var(--danger);
}
</style>
