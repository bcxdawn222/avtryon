<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { Card } from './compositor/cards';
import { createCompositor, type Readout } from './compositor/compositor';
import { NV12_BYTES } from './compositor/nv12';

// Local preview of exactly what other apps will receive (the compositor canvas, label included).
// Camera and try-on sources arrive in PR4 / PR5; until then the three cards can be picked here.
const cards: { card: Card; name: string }[] = [
  { card: 'test', name: '测试卡' },
  { card: 'connecting', name: '连接卡' },
  { card: 'paused', name: '暂停卡' },
];

const host = ref<HTMLDivElement>();
const current = ref<Card>('test');
const readout = ref<Readout | '检测中'>('检测中');
const compositor = createCompositor();
const probe = new Uint8Array(NV12_BYTES);
let frame = 0;
let lastProbe = 0;

function pick(card: Card): void {
  current.value = card;
  compositor.setSource({ kind: 'card', card });
}

function tick(now: number): void {
  // Once a second read a full frame too, so the preview reports which readout path this machine uses.
  if (now - lastProbe > 1000) {
    lastProbe = now;
    readout.value = compositor.readFrame(probe).readout;
  } else {
    compositor.renderFrame();
  }
  frame = requestAnimationFrame(tick);
}

onMounted(() => {
  host.value?.append(compositor.canvas);
  pick('test');
  frame = requestAnimationFrame(tick);
});

onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <section class="preview">
    <div class="cards">
      <button v-for="c in cards" :key="c.card" :class="{ on: c.card === current }" @click="pick(c.card)">{{ c.name }}</button>
    </div>
    <div ref="host" class="screen"></div>
    <p class="meta">对方看到的画面 · 1280×720 · 读出：{{ readout }}</p>
  </section>
</template>

<style>
.preview { max-width: 960px; }
.cards { display: flex; gap: 8px; margin-bottom: 12px; }
.cards button { padding: 6px 14px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
.cards button.on { border-color: #8ab4f8; color: #8ab4f8; }
.screen canvas { display: block; width: 100%; height: auto; border-radius: 8px; background: #000; }
.meta { margin: 8px 0 0; color: #9aa0a6; font-size: 13px; }
</style>
