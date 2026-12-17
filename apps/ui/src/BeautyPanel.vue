<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { beauty, FILTERS, quickBeauty, resetBeauty } from './beauty/beauty';
import type { EffectStatus } from './compositor/compositor';
import { compositor } from './output';

const SLIDERS = [
  { key: 'smoothing', label: '磨皮' },
  { key: 'whiten', label: '美白' },
  { key: 'rosy', label: '红润' },
  { key: 'clarity', label: '清晰' },
] as const;

const effectStatus = ref<EffectStatus>(compositor.effectStatus);
let stopStatus: (() => void) | undefined;
onMounted(() => {
  effectStatus.value = compositor.effectStatus;
  stopStatus = compositor.onEffectStatus((status) => {
    effectStatus.value = status;
  });
});
onUnmounted(() => {
  stopStatus?.();
});
</script>

<template>
  <section class="beauty" aria-labelledby="beauty-title">
    <header class="beauty-head">
      <div>
        <h2 id="beauty-title">美颜滤镜</h2>
        <p class="sub">实时作用在本页预览和 avtryon Camera 输出</p>
      </div>
      <div class="beauty-actions">
        <label class="switch">
          <input v-model="beauty.enabled" type="checkbox" />
          <span>开启</span>
        </label>
        <button type="button" :disabled="!beauty.enabled" @click="quickBeauty">一键美颜</button>
        <button type="button" @click="resetBeauty">重置</button>
      </div>
    </header>

    <p v-if="effectStatus === 'unavailable'" class="effect-unavailable" role="status">
      这台电脑的显卡用不了美颜，画面不加滤镜
    </p>

    <div class="beauty-body" :class="{ off: !beauty.enabled }">
      <div class="beauty-sliders">
        <label v-for="item in SLIDERS" :key="item.key" class="slider">
          <span class="name">{{ item.label }}</span>
          <input v-model.number="beauty[item.key]" type="range" min="0" max="100" step="1" :disabled="!beauty.enabled" />
          <span class="value">{{ beauty[item.key] }}</span>
        </label>
      </div>

      <div class="filters" role="group" aria-label="滤镜">
        <button
          v-for="filter in FILTERS"
          :key="filter.id"
          type="button"
          class="filter"
          :class="{ on: beauty.filter === filter.id }"
          :disabled="!beauty.enabled"
          @click="beauty.filter = filter.id"
        >
          {{ filter.name }}
        </button>
      </div>

      <label class="slider strength">
        <span class="name">滤镜强度</span>
        <input
          v-model.number="beauty.intensity"
          type="range"
          min="0"
          max="100"
          step="1"
          :disabled="!beauty.enabled || beauty.filter === 'none'"
        />
        <span class="value">{{ beauty.intensity }}</span>
      </label>
    </div>
  </section>
</template>

<style>
.beauty {
  margin-top: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}
.beauty-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.beauty h2 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); }
.beauty .sub { margin: 4px 0 0; color: var(--text-muted); font-size: 12px; }
.beauty .effect-unavailable { margin: 8px 0 0; color: var(--warning); font-size: 12px; }
.beauty-actions { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.beauty .switch { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); font-size: 13px; cursor: pointer; }
.beauty button {
  padding: 5px 10px; border: 1px solid var(--border-default); border-radius: var(--radius-sm);
  background: var(--bg-surface); color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}
.beauty button:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }
.beauty button:disabled { opacity: 0.45; cursor: default; }
.beauty-body { margin-top: var(--space-3); display: grid; gap: var(--space-3); }
.beauty-body.off { opacity: 0.55; }
.beauty-sliders { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2) var(--space-4); }
.beauty .slider { display: grid; grid-template-columns: 48px minmax(0, 1fr) 28px; align-items: center; gap: var(--space-2); }
.beauty .slider .name { color: var(--text-secondary); font-size: 12px; }
.beauty .slider .value { color: var(--text-muted); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
.beauty input[type='range'] { width: 100%; accent-color: var(--accent); cursor: pointer; }
.beauty input[type='range']:disabled { cursor: default; }
.beauty .filters { display: flex; flex-wrap: wrap; gap: 6px; }
.beauty .filter { min-width: 48px; }
.beauty .filter.on { border-color: var(--accent-border); background: var(--bg-surface-active); color: var(--text-primary); }
.beauty .strength { max-width: 360px; }
@media (max-width: 720px) {
  .beauty-sliders { grid-template-columns: 1fr; }
}
</style>
