<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  beauty,
  FILTERS,
  quickBeauty,
  resetBeauty,
  toEffectUniforms,
  type BeautyParams,
  type FilterId,
} from './beauty/beauty';
import { BUILTIN_PRESETS, loadFilterThumbnails, type CustomPreset } from './beauty/presets';
import {
  beautyStore,
  createCompareController,
  MAX_CUSTOM_PRESETS,
  MAX_PRESET_NAME_LENGTH,
} from './beauty/store';
import type { EffectStatus } from './compositor/compositor';
import { compositor } from './output';

const SLIDERS = [
  { key: 'smoothing', label: '磨皮' },
  { key: 'whiten', label: '美白' },
  { key: 'rosy', label: '红润' },
  { key: 'clarity', label: '清晰' },
] as const;

const panelEl = ref<HTMLElement>();
const compareBtn = ref<HTMLButtonElement>();
const presetNameInput = ref<HTMLInputElement>();

const comparing = ref(false);
let spaceHeld = false;
const compare = createCompareController(
  (effect) => compositor.setEffect(effect),
  () => toEffectUniforms(beauty),
);

const customPresets = ref<CustomPreset[]>(beautyStore.listCustomPresets());
const savingPreset = ref(false);
const presetName = ref('');
const saveError = ref('');
const thumbs = ref<Partial<Record<FilterId, string>>>({});

const activePresetId = computed(() => {
  // Touch customPresets.value so deletion/addition recomputes the active highlight.
  void customPresets.value.length;
  return beautyStore.findMatchingPresetId(beauty);
});

function onCompareDown(event: MouseEvent): void {
  if (!beauty.enabled || event.button !== 0) return;
  comparing.value = compare.start('pointer');
}

function stopPointerCompare(): void {
  comparing.value = compare.end('pointer');
}

function stopAllCompare(): void {
  spaceHeld = false;
  comparing.value = compare.cancelAll();
}

function canStartSpaceCompare(target: EventTarget | null): boolean {
  if (!beauty.enabled || savingPreset.value) return false;
  if (!panelEl.value || panelEl.value.offsetParent === null) return false;
  if (target instanceof HTMLElement) {
    if (target === compareBtn.value) return true;
    if (target.isContentEditable) return false;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return false;
    if (target.tagName === 'INPUT') return (target as HTMLInputElement).type === 'range';
    const interactive = target.closest('button, a[href]');
    if (interactive) {
      return (
        interactive === compareBtn.value ||
        interactive.classList.contains('filter') ||
        interactive.classList.contains('preset')
      );
    }
  }
  return true;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (spaceHeld) {
    event.preventDefault();
    return;
  }
  if (event.repeat || !canStartSpaceCompare(event.target)) return;
  event.preventDefault();
  spaceHeld = true;
  comparing.value = compare.start('keyboard');
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.code !== 'Space' || !spaceHeld) return;
  event.preventDefault();
  spaceHeld = false;
  comparing.value = compare.end('keyboard');
}

function onVisibilityChange(): void {
  if (document.hidden) stopAllCompare();
}

watch(
  () => beauty.enabled,
  (enabled) => {
    if (!enabled) stopAllCompare();
  },
);

function onSelectFilter(id: FilterId): void {
  Object.assign(beauty, beautyStore.selectFilter(beauty, id));
}

function onIntensityChange(): void {
  beautyStore.setFilterIntensity(beauty.filter, beauty.intensity);
}

function onApplyPreset(params: BeautyParams): void {
  Object.assign(beauty, beautyStore.applyPreset(beauty, params));
}

function onQuickBeauty(): void {
  quickBeauty();
  beautyStore.setFilterIntensity(beauty.filter, beauty.intensity);
}

function onResetBeauty(): void {
  stopAllCompare();
  resetBeauty();
}

function openSaveForm(): void {
  saveError.value = '';
  presetName.value = '';
  savingPreset.value = true;
  void nextTick(() => presetNameInput.value?.focus());
}

function closeSaveForm(): void {
  savingPreset.value = false;
  saveError.value = '';
  presetName.value = '';
}

function onSavePreset(): void {
  const result = beautyStore.saveCustomPreset(presetName.value, {
    smoothing: beauty.smoothing,
    whiten: beauty.whiten,
    rosy: beauty.rosy,
    clarity: beauty.clarity,
    filter: beauty.filter,
    intensity: beauty.intensity,
  });
  if (!result.ok) {
    saveError.value = result.message;
    return;
  }
  customPresets.value = beautyStore.listCustomPresets();
  closeSaveForm();
}

function onDeletePreset(id: string): void {
  if (beautyStore.deleteCustomPreset(id)) {
    customPresets.value = beautyStore.listCustomPresets();
  }
}

onMounted(() => {
  window.addEventListener('pointerup', stopPointerCompare);
  window.addEventListener('pointercancel', stopPointerCompare);
  window.addEventListener('mouseup', stopPointerCompare);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', stopAllCompare);
  document.addEventListener('visibilitychange', onVisibilityChange);
  void loadFilterThumbnails().then((rendered) => {
    thumbs.value = rendered;
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('pointerup', stopPointerCompare);
  window.removeEventListener('pointercancel', stopPointerCompare);
  window.removeEventListener('mouseup', stopPointerCompare);
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('keyup', onKeyUp);
  window.removeEventListener('blur', stopAllCompare);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopAllCompare();
});

// W7: the GPU effect pass reports when this machine cannot run it.
const effectStatus = ref<EffectStatus>(compositor.effectStatus);
let stopStatus: (() => void) | undefined;
onMounted(() => {
  effectStatus.value = compositor.effectStatus;
  stopStatus = compositor.onEffectStatus((status) => {
    effectStatus.value = status;
  });
});
onBeforeUnmount(() => stopStatus?.());
</script>

<template>
  <section ref="panelEl" class="beauty" aria-labelledby="beauty-title">
    <header class="beauty-head">
      <div>
        <h2 id="beauty-title">美颜滤镜</h2>
        <p class="sub">同步到预览和虚拟摄像头</p>
      </div>
      <label class="switch">
        <input v-model="beauty.enabled" type="checkbox" aria-label="开启美颜" />
      </label>
      <div class="beauty-actions">
        <button
          ref="compareBtn"
          type="button"
          class="compare"
          :class="{ on: comparing }"
          :disabled="!beauty.enabled"
          :aria-pressed="comparing"
          title="按住鼠标或空格键临时查看原图"
          @pointerdown="onCompareDown"
          @mousedown="onCompareDown"
        >
          对比原图
        </button>
        <button type="button" :disabled="!beauty.enabled" @click="onQuickBeauty">一键美颜</button>
        <button type="button" @click="onResetBeauty">重置</button>
      </div>
    </header>

    <p v-if="effectStatus === 'unavailable'" class="effect-unavailable" role="status">
      这台电脑的显卡用不了美颜，画面不加滤镜
    </p>

    <div class="beauty-body" :class="{ off: !beauty.enabled }">
      <div class="presets-block">
        <div class="presets" role="group" aria-label="美颜预设">
          <button
            v-for="preset in BUILTIN_PRESETS"
            :key="preset.id"
            type="button"
            class="preset"
            :class="{ on: activePresetId === preset.id }"
            :disabled="!beauty.enabled"
            @click="onApplyPreset(preset.params)"
          >
            {{ preset.name }}
          </button>
          <span v-for="preset in customPresets" :key="preset.id" class="custom-preset">
            <button
              type="button"
              class="preset"
              :class="{ on: activePresetId === preset.id }"
              :disabled="!beauty.enabled"
              @click="onApplyPreset(preset.params)"
            >
              {{ preset.name }}
            </button>
            <button
              type="button"
              class="preset-del"
              :aria-label="`删除预设 ${preset.name}`"
              title="删除预设"
              @click="onDeletePreset(preset.id)"
            >
              ×
            </button>
          </span>
          <button
            type="button"
            class="preset-save-trigger"
            :disabled="!beauty.enabled || customPresets.length >= MAX_CUSTOM_PRESETS"
            :title="customPresets.length >= MAX_CUSTOM_PRESETS ? `最多保存 ${MAX_CUSTOM_PRESETS} 个自定义预设` : '把当前参数存为自定义预设'"
            @click="openSaveForm"
          >
            存为我的预设
          </button>
        </div>

        <form v-if="savingPreset" class="preset-form" @submit.prevent="onSavePreset">
          <input
            ref="presetNameInput"
            v-model="presetName"
            type="text"
            :maxlength="MAX_PRESET_NAME_LENGTH"
            placeholder="输入预设名（1～12字）"
            aria-label="预设名称"
            @keydown.escape.prevent="closeSaveForm"
          />
          <button type="submit">保存</button>
          <button type="button" @click="closeSaveForm">取消</button>
          <span v-if="saveError" class="preset-err" role="alert">{{ saveError }}</span>
        </form>
      </div>

      <div class="beauty-sliders">
        <label v-for="item in SLIDERS" :key="item.key" class="slider">
          <span class="name">{{ item.label }}</span>
          <input v-model.number="beauty[item.key]" :style="{ '--amount': `${beauty[item.key]}%` }" type="range" min="0" max="100" step="1" :disabled="!beauty.enabled" />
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
          @click="onSelectFilter(filter.id)"
        >
          <img v-if="thumbs[filter.id]" :src="thumbs[filter.id]" alt="" class="filter-thumb" width="48" height="48" />
          <span v-else class="filter-thumb placeholder" aria-hidden="true" />
          <span class="filter-name">{{ filter.name }}</span>
        </button>
      </div>

      <label class="slider strength">
        <span class="name">滤镜强度</span>
        <input
          v-model.number="beauty.intensity"
          :style="{ '--amount': `${beauty.intensity}%` }"
          type="range"
          min="0"
          max="100"
          step="1"
          :disabled="!beauty.enabled || beauty.filter === 'none'"
          @input="onIntensityChange"
          @change="onIntensityChange"
        />
        <span class="value">{{ beauty.intensity }}</span>
      </label>
    </div>
  </section>
</template>

<style>
.beauty { margin-top: 16px; }
.beauty-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.beauty h2 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text-primary); }
.beauty .sub { margin: 4px 0 0; color: var(--text-muted); font-size: 12px; }
.beauty .effect-unavailable { margin: 8px 0 0; color: var(--warning); font-size: 12px; }
.beauty-actions { width: 100%; display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.beauty .switch { display: inline-flex; align-items: center; gap: 6px; color: var(--text-secondary); font-size: 13px; cursor: pointer; }
.beauty button {
  padding: 5px 8px; border: 1px solid var(--border-default); border-radius: var(--radius-sm);
  background: var(--bg-surface); color: var(--text-secondary); font: inherit; font-size: 12px; cursor: pointer;
}
.beauty button:hover:not(:disabled) { background: var(--bg-surface-hover); color: var(--text-primary); }
.beauty button:disabled { opacity: 0.7; cursor: default; }
.beauty button.compare.on { border-color: var(--accent-border); background: var(--bg-surface-active); color: var(--text-primary); }
.beauty-body { margin-top: var(--space-3); display: grid; gap: var(--space-3); }
.beauty-body.off { opacity: 0.8; }
.beauty .presets-block { display: grid; gap: var(--space-2); }
.beauty .presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.beauty .preset.on { border-color: var(--accent-border); background: var(--bg-surface-active); color: var(--text-primary); }
.beauty .custom-preset { display: inline-flex; align-items: stretch; }
.beauty .custom-preset .preset { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.beauty .custom-preset .preset-del {
  padding: 5px 7px; border-left: 0; border-top-left-radius: 0; border-bottom-left-radius: 0; color: var(--text-muted);
}
.beauty .custom-preset .preset-del:hover:not(:disabled) { color: var(--danger); background: var(--danger-soft); }
.beauty .preset-save-trigger { border-style: dashed; }
.beauty .preset { padding-inline: 7px; }
.beauty .preset-form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.beauty .preset-form input {
  width: 170px; padding: 5px 8px; border: 1px solid var(--border-default); border-radius: var(--radius-sm);
  background: var(--bg-surface); color: var(--text-primary); font: inherit; font-size: 12px;
}
.beauty .preset-err { color: var(--danger); font-size: 12px; }
.beauty-sliders { display: grid; grid-template-columns: minmax(0, 1fr); gap: 13px; margin: 4px 0; }
.beauty .slider { display: grid; grid-template-columns: 48px minmax(0, 1fr) 28px; align-items: center; gap: var(--space-2); }
.beauty .slider .name { color: var(--text-secondary); font-size: 12px; }
.beauty .slider .value { color: var(--text-muted); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
.beauty input[type='range'] { width: 100%; margin: 0; accent-color: var(--accent); cursor: pointer; }
.beauty input[type='range']:disabled { cursor: default; opacity: 0.58; }
@media (forced-colors: none) {
  .beauty input[type='range'] { appearance: none; height: 20px; background: transparent; }
  .beauty input[type='range']::-webkit-slider-runnable-track {
    height: 4px; border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--amount), var(--bg-surface-active) var(--amount));
  }
  .beauty input[type='range']::-webkit-slider-thumb {
    appearance: none; width: 12px; height: 12px; margin-top: -4px; border-radius: 50%; background: white;
    transition: box-shadow var(--transition-fast);
  }
  .beauty input[type='range']:enabled:hover::-webkit-slider-thumb { box-shadow: 0 0 0 5px #ffffff20; }
}
.beauty .filters { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; }
.beauty .filter {
  display: inline-flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 3px 3px 5px;
}
.beauty .filter-thumb {
  display: block; width: 100%; height: 48px; border-radius: var(--radius-xs);
  object-fit: cover; background: var(--bg-elevated);
}
.beauty .filter-name { font-size: 11px; line-height: 1.2; }
.beauty .filter.on { border-color: var(--accent-border); background: var(--bg-surface-active); color: var(--text-primary); }
.beauty .strength { max-width: 360px; }
.beauty-actions button { flex: 1 0 auto; }
</style>
