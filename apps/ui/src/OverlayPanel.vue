<script setup lang="ts">
import { AI_FONT_MAX, AI_FONT_MIN, overlay, resetOverlay } from './overlay';

// Compact controls for the on-air layers drawn by the compositor. Dragging on the preview changes positions;
// wheel over the AI label changes its size.
const COLORS = ['#F5F5F7', '#111111', '#FFD60A', '#FF453A', '#30D158', '#0A84FF'];
</script>

<template>
  <details class="overlay-box">
    <summary>上镜叠加</summary>
    <div class="rows">
      <div class="row">
        <label class="check"><input v-model="overlay.aiVisible" type="checkbox" /> AI 标识</label>
        <input v-model="overlay.aiText" class="text" type="text" maxlength="24" aria-label="AI 标识文字" />
        <input v-model="overlay.aiColor" class="color" type="color" aria-label="AI 标识颜色" />
      </div>
      <div class="swatches">
        <button v-for="c in COLORS" :key="c" type="button" class="swatch" :class="{ on: overlay.aiColor === c }" :style="{ background: c }" :aria-label="`颜色 ${c}`" @click="overlay.aiColor = c" />
        <button class="reset" type="button" @click="resetOverlay">重置位置</button>
      </div>
      <div class="row sliders">
        <label>标识大小 <input v-model.number="overlay.aiFontRatio" type="range" :min="AI_FONT_MIN" :max="AI_FONT_MAX" step="0.002" /></label>
        <label>标识横向 <input v-model.number="overlay.aiX" type="range" min="0.02" max="0.98" step="0.01" /></label>
        <label>标识纵向 <input v-model.number="overlay.aiY" type="range" min="0.02" max="0.98" step="0.01" /></label>
      </div>
      <div class="row">
        <label class="check"><input v-model="overlay.showPip" type="checkbox" /> 原相机小窗</label>
        <span class="hint">生成画面右下角的对比小窗，可拖动</span>
      </div>
      <div class="row sliders">
        <label>小窗横向 <input v-model.number="overlay.pipX" type="range" min="0.1" max="0.9" step="0.01" /></label>
        <label>小窗纵向 <input v-model.number="overlay.pipY" type="range" min="0.1" max="0.9" step="0.01" /></label>
      </div>
    </div>
  </details>
</template>

<style>
.overlay-box { margin-top: var(--space-3); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); background: var(--bg-panel); }
.overlay-box summary { padding: 8px 12px; color: var(--text-secondary); font-size: 13px; cursor: pointer; user-select: none; }
.overlay-box[open] summary { border-bottom: 1px solid var(--border-subtle); color: var(--text-primary); }
.overlay-box .rows { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; }
.overlay-box .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--text-secondary); }
.overlay-box .check { display: inline-flex; align-items: center; gap: 5px; color: var(--text-primary); }
.overlay-box .text { width: 110px; padding: 4px 7px; border: 1px solid var(--border-default); border-radius: var(--radius-xs); background: var(--bg-app); color: var(--text-primary); font: inherit; }
.overlay-box .color { width: 28px; height: 24px; padding: 0; border: 0; background: none; }
.overlay-box .swatches { display: flex; align-items: center; gap: 6px; }
.overlay-box .swatch { width: 18px; height: 18px; padding: 0; border: 2px solid transparent; border-radius: 50%; cursor: pointer; }
.overlay-box .swatch.on { border-color: var(--accent); }
.overlay-box .reset { margin-left: auto; padding: 3px 8px; border: 1px solid var(--border-default); border-radius: var(--radius-xs); background: var(--bg-surface); color: var(--text-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.overlay-box .sliders { gap: 14px; }
.overlay-box .sliders label { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.overlay-box input[type='range'] { width: 70px; accent-color: var(--accent); }
.overlay-box .hint { color: var(--text-muted); font-size: 11px; }
</style>
