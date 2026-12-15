<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { Card } from './compositor/cards';
import { compositor, readout, setSource, sharedWithHost } from './output';

// Local preview of exactly what other apps receive: the output compositor's canvas, label included.
// Camera and try-on sources arrive in PR4 / PR5; until then the three cards can be picked here.
const cards: { card: Card; name: string }[] = [
  { card: 'test', name: '测试卡' },
  { card: 'connecting', name: '连接卡' },
  { card: 'paused', name: '暂停卡' },
];

const host = ref<HTMLDivElement>();
const current = ref<Card>('test');

function pick(card: Card): void {
  current.value = card;
  setSource({ kind: 'card', card });
}

onMounted(() => {
  host.value?.append(compositor.canvas);
  pick('test');
});
</script>

<template>
  <section class="preview">
    <div class="cards">
      <button v-for="c in cards" :key="c.card" :class="{ on: c.card === current }" @click="pick(c.card)">{{ c.name }}</button>
    </div>
    <div ref="host" class="screen"></div>
    <p class="meta">
      对方看到的画面 · 1280×720 · 30fps ·
      {{ sharedWithHost ? `已送往虚拟摄像头，读出：${readout ?? '…'}` : '只在本页预览（没有宿主）' }}
    </p>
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
