<script setup lang="ts">
import { computed } from 'vue';
import { formatStats } from './stats';
import { tryon } from './tryon';

// Live generation metrics under the preview; hidden when not generating, updated at most once per second by tryon.ts.

const active = computed(() => tryon.status.value.kind === 'starting' || tryon.status.value.kind === 'on');
const view = computed(() => formatStats(tryon.stats.value));
</script>

<template>
  <p v-if="active" class="stats-bar" aria-label="实时生成统计">
    <span>到达 {{ view.arrivalFps }}</span>
    <span class="sep" aria-hidden="true">·</span>
    <span>上屏 {{ view.renderFps }}</span>
    <span class="sep" aria-hidden="true">·</span>
    <span title="Agora 传输链路的延迟，不含 AI 生成时间">网络延迟 {{ view.delay }}</span>
    <span class="sep" aria-hidden="true">·</span>
    <span>上行 {{ view.uplink }}</span>
    <span class="sep" aria-hidden="true">·</span>
    <span>下行 {{ view.downlink }}</span>
  </p>
</template>

<style>
.stats-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.stats-bar .sep { color: var(--text-muted); }
</style>
