<script setup lang="ts">
import { computed } from 'vue';
import type { Overview } from '../../../../services/api/src/admin/contract';
import { formatNumber, formatTime } from '../format';

const props = defineProps<{
  points: Overview['pointsHistory'];
}>();

const W = 960;
const H = 200;
const PAD = { top: 14, right: 16, bottom: 26, left: 66 };

const chart = computed(() => {
  const list = props.points;
  if (list.length < 2) return null;
  const values = list.map((p) => p.balance);
  const minRaw = Math.min(...values);
  const maxRaw = Math.max(...values);
  const span = maxRaw - minRaw || Math.max(100, Math.abs(maxRaw) * 0.1 || 100);
  const minY = Math.max(0, Math.floor(minRaw - span * 0.1));
  const maxY = Math.ceil(maxRaw + span * 0.1);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const firstAt = list[0]!.at;
  const lastAt = list[list.length - 1]!.at;
  const timeSpan = lastAt - firstAt || 1;

  const coords = list.map((p, idx) => {
    const x = PAD.left + (lastAt === firstAt ? (idx / (list.length - 1)) * plotW : ((p.at - firstAt) / timeSpan) * plotW);
    const y = PAD.top + (1 - (p.balance - minY) / (maxY - minY || 1)) * plotH;
    return { x, y, at: p.at, balance: p.balance };
  });

  const line = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const baseY = PAD.top + plotH;
  const area = `${first.x.toFixed(1)},${baseY} ${line} ${last.x.toFixed(1)},${baseY}`;
  const midYVal = Math.round((minY + maxY) / 2);
  const midAt = Math.round((firstAt + lastAt) / 2);

  return {
    coords,
    line,
    area,
    baseY,
    yTicks: [
      { y: PAD.top, label: formatNumber(maxY) },
      { y: PAD.top + plotH / 2, label: formatNumber(midYVal) },
      { y: baseY, label: formatNumber(minY) },
    ],
    xTicks: [
      { x: PAD.left, anchor: 'start' as const, label: formatTime(firstAt).slice(5) },
      { x: PAD.left + plotW / 2, anchor: 'middle' as const, label: formatTime(midAt).slice(5) },
      { x: PAD.left + plotW, anchor: 'end' as const, label: formatTime(lastAt).slice(5) },
    ],
  };
});
</script>

<template>
  <div v-if="!chart" class="state-box">快照数据不足，攒够 2 条后显示 7 天余额走势。</div>
  <svg v-else class="chart" :viewBox="`0 0 ${W} ${H}`" role="img" aria-label="近 7 天 Xmax 积分余额走势">
    <g v-for="t in chart.yTicks" :key="t.y">
      <line :x1="PAD.left" :x2="W - PAD.right" :y1="t.y" :y2="t.y" class="grid" />
      <text :x="PAD.left - 8" :y="t.y + 4" text-anchor="end" class="axis num">{{ t.label }}</text>
    </g>
    <polygon :points="chart.area" class="area" />
    <polyline :points="chart.line" class="line" fill="none" />
    <circle
      v-for="(c, i) in chart.coords"
      :key="i"
      :cx="c.x"
      :cy="c.y"
      r="2.5"
      class="pt"
    >
      <title>{{ formatTime(c.at) }}：{{ formatNumber(c.balance) }} 积分</title>
    </circle>
    <text v-for="t in chart.xTicks" :key="t.x" :x="t.x" :y="H - 6" :text-anchor="t.anchor" class="axis num">
      {{ t.label }}
    </text>
  </svg>
</template>

<style scoped>
.chart {
  width: 100%;
  height: 190px;
  display: block;
}

.grid {
  stroke: rgba(255, 255, 255, 0.08);
  stroke-width: 1;
}

.axis {
  fill: var(--text-muted);
  font-size: 11px;
}

.area {
  fill: rgba(230, 230, 230, 0.08);
}

.line {
  stroke: #e6e6e6;
  stroke-width: 1.8;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.pt {
  fill: #e6e6e6;
}
</style>
