<script setup lang="ts">
import VoicePanel from './audio/VoicePanel.vue';
import { ORIENTATION, setOrientation, type Orientation } from './orientation';

// Sizes are fixed at load (orientation.ts), so a change saves and reloads; the session and the camera stop.
const CHOICES: { id: Orientation; label: string; hint: string }[] = [
  { id: 'landscape', label: '横屏 16:9 · 1280×720', hint: 'OBS、腾讯会议、微信' },
  { id: 'landscapeFhd', label: '横屏 16:9 · 1920×1080', hint: '高清横屏直播' },
  { id: 'classic', label: '横屏 4:3 · 1536×1152', hint: '4:3 老平台 / 摄像头' },
  { id: 'portrait', label: '竖屏 9:16 · 720×1280', hint: '抖音直播' },
  { id: 'portraitFhd', label: '竖屏 9:16 · 1080×1920', hint: '高清竖屏直播' },
];
function pickOrientation(o: Orientation): void {
  if (o === ORIENTATION) return;
  if (!window.confirm('切换画面方向后 幻映 Live 会重新加载，正在进行的实时生成会停止，摄像头要重新打开。现在切换吗？')) return;
  setOrientation(o);
  location.reload();
}
</script>

<template>
  <div class="settings-stack">
  <section class="settings">
    <h2>输出画幅</h2>
    <div class="orientation" role="radiogroup" aria-label="画面方向">
      <label v-for="c in CHOICES" :key="c.id" :class="{ on: ORIENTATION === c.id }">
        <input type="radio" name="orientation" :checked="ORIENTATION === c.id" @change="pickOrientation(c.id)" />
        <span>{{ c.label }}</span><small>{{ c.hint }}</small>
      </label>
    </div>
    <p class="note">1080p 和 4:3 会从摄像头画面中间裁出对应比例并占用更多带宽；切换画幅会重新加载，正在进行的实时生成会停止。直播软件里要选对应的分辨率。</p>
  </section>
  <VoicePanel />
  </div>
</template>

<style>
.settings .orientation { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
.settings .orientation label {
  display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid var(--border-default);
  border-radius: var(--radius-sm); background: var(--bg-surface); cursor: pointer;
}
.settings .orientation label:hover { background: var(--bg-surface-hover); }
.settings .orientation label.on { border-color: var(--accent-border); background: var(--bg-surface-active); }
.settings .orientation small { color: var(--text-muted); font-size: 12px; }
.settings {
  max-width: 720px;
  padding: var(--space-5) var(--space-6);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}
.settings-stack { max-width: 720px; display: flex; flex-direction: column; gap: 16px; }
.settings-stack .settings, .settings-stack > :deep(.voice) { max-width: none; }

.settings h2 {
  margin: 0 0 var(--space-3);
  font-size: 20px;
  font-weight: 600;
  color: var(--text-primary);
}

.settings p {
  margin: 0 0 var(--space-4);
  color: var(--text-secondary);
  line-height: 1.6;
}

.settings .note {
  margin: var(--space-3) 0 0;
  color: var(--text-muted);
  font-size: 13px;
}
</style>
