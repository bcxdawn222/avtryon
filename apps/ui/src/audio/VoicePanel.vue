<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { inHost, postToHost } from '../host';
import { MAX_DELAY_MS, MAX_GAIN_PERCENT, VIRTUAL_OUTPUT_PATTERN, voice } from './voice';
import { outputDeviceLabel } from './voice-config';

// Self-contained panel: mounting it loads the persisted settings, lists the audio devices and resumes the route when
// the saved `enabled` is true. Leaving the panel does not stop the route; page hide/unload stops it in voice.ts.

const state = voice.state;
const driverNotice = ref('');
const hasVirtualOutput = computed(() => state.outputs.some((device) => VIRTUAL_OUTPUT_PATTERN.test(device.label)));

// Writable computeds keep the selects in sync when the device lists arrive or shrink asynchronously.
const microphone = computed({
  get: () => state.microphoneId,
  set: (deviceId: string) => {
    void voice.setMicrophone(deviceId);
  },
});
const output = computed({
  get: () => state.outputDeviceId,
  set: (deviceId: string) => {
    void voice.setOutput(deviceId);
  },
});

const statusText = computed(() => {
  if (state.running) {
    const output = outputDeviceLabel(state.outputs, state.outputDeviceId);
    return output ? `运行中 → ${output}` : '运行中';
  }
  if (state.error) return '启动失败';
  return state.enabled ? '正在启动' : '已关闭';
});

const routeHint = computed(() => {
  if (state.running || state.error || state.outputs.length === 0) return '';
  return state.outputs.some((device) => VIRTUAL_OUTPUT_PATTERN.test(device.label))
    ? ''
    : '没找到 CABLE Input 等虚拟声卡，先装 VB-Audio Virtual Cable';
});

function labelOr(label: string, index: number, prefix: string): string {
  return label || `${prefix} ${index + 1}`;
}

function onToggle(event: Event): void {
  void voice.setEnabled((event.target as HTMLInputElement).checked);
}

function onStart(): void {
  void voice.start();
}

function onStop(): void {
  voice.stop();
}

function onDelay(event: Event): void {
  voice.setDelay(Number((event.target as HTMLInputElement).value));
}

function onGain(event: Event): void {
  voice.setGain(Number((event.target as HTMLInputElement).value));
}

function installDriver(): void {
  if (!inHost()) {
    window.open('https://vb-audio.com/Cable/', '_blank', 'noreferrer');
    return;
  }
  postToHost({ t: 'installAudioDriver' });
  driverNotice.value = '已启动 VB-CABLE 安装程序，请在 UAC 里允许；装完刷新设备再开启音画同步。';
}

onMounted(() => {
  void voice.init();
});
</script>

<template>
  <section class="voice" aria-labelledby="voice-title">
    <header class="voice-head">
      <div class="voice-heading">
        <h2 id="voice-title">虚拟麦克风</h2>
        <span class="voice-status" :class="{ on: state.running, err: !state.running && !!state.error }" role="status">
          {{ statusText }}
        </span>
      </div>
      <label class="switch">
        <input type="checkbox" :checked="state.enabled" @change="onToggle" />
        <span>音画同步</span>
      </label>
    </header>

    <div class="voice-grid">
      <label class="field">
        <span class="name">麦克风</span>
        <select v-model="microphone">
          <option value="">系统默认麦克风</option>
          <option v-for="(device, index) in state.microphones" :key="device.deviceId" :value="device.deviceId">
            {{ labelOr(device.label, index, '麦克风') }}
          </option>
        </select>
      </label>
      <label class="field">
        <span class="name">输出设备</span>
        <select v-model="output">
          <option value="">自动（优先虚拟声卡）</option>
          <option v-for="(device, index) in state.outputs" :key="device.deviceId" :value="device.deviceId">
            {{ labelOr(device.label, index, '输出设备') }}
          </option>
        </select>
      </label>
      <label class="slider">
        <span class="name">延迟</span>
        <input type="range" min="0" :max="MAX_DELAY_MS" step="10" :value="state.delayMs" @input="onDelay" />
        <span class="value">{{ state.delayMs }} ms</span>
      </label>
      <label class="slider">
        <span class="name">增益</span>
        <input type="range" min="0" :max="MAX_GAIN_PERCENT" step="1" :value="state.gain" @input="onGain" />
        <span class="value">{{ state.gain }}%</span>
      </label>
    </div>

    <div class="voice-actions">
      <button type="button" :disabled="state.running" @click="onStart">启动</button>
      <button type="button" :disabled="!state.running && !state.enabled" @click="onStop">停止</button>
      <button v-if="state.outputs.length > 0 && !hasVirtualOutput" type="button" @click="installDriver">安装 VB-CABLE 驱动</button>
      <span v-if="routeHint" class="voice-hint">{{ routeHint }}</span>
    </div>
    <p v-if="driverNotice" class="voice-hint" role="status">{{ driverNotice }}</p>
    <p v-if="state.error" class="voice-error" role="alert">{{ state.error }}</p>
  </section>
</template>

<style>
.voice {
  max-width: 720px;
  padding: var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}
.voice-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.voice-heading { display: flex; align-items: baseline; gap: var(--space-2); flex-wrap: wrap; min-width: 0; }
.voice h2 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); }
.voice .voice-status { color: var(--text-muted); font-size: 12px; overflow-wrap: anywhere; }
.voice .voice-status.on { color: var(--success); }
.voice .voice-status.err { color: var(--danger); }
.voice .switch { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); font-size: 13px; cursor: pointer; }
.voice-grid { margin-top: var(--space-3); display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2) var(--space-4); }
.voice .field { display: grid; gap: 4px; min-width: 0; }
.voice .name { color: var(--text-secondary); font-size: 12px; }
.voice select {
  width: 100%; min-width: 0; padding: 4px 6px; border: 1px solid var(--border-default);
  border-radius: var(--radius-sm); background: var(--bg-surface); color: var(--text-primary);
  font: inherit; font-size: 12px;
}
.voice .slider { grid-column: 1 / -1; display: grid; grid-template-columns: 36px minmax(0, 1fr) 64px; align-items: center; gap: var(--space-2); }
.voice .slider .value { color: var(--text-muted); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
.voice input[type='range'] { width: 100%; accent-color: var(--accent); cursor: pointer; }
.voice-actions { margin-top: var(--space-3); display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.voice button {
  padding: 5px 10px; border: 1px solid var(--border-default); border-radius: var(--radius-sm);
  background: var(--bg-surface); color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}
.voice button:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }
.voice button:disabled { opacity: 0.45; cursor: default; }
.voice .voice-hint { color: var(--text-muted); font-size: 12px; }
.voice .voice-error { margin: var(--space-2) 0 0; color: var(--danger); font-size: 12px; }
@media (max-width: 560px) {
  .voice-grid { grid-template-columns: 1fr; }
}
</style>
