<script setup lang="ts">
import { ORIENTATION, setOrientation, type Orientation } from './orientation';

// Sizes are fixed at load (orientation.ts), so a change saves and reloads; the session and the camera stop.
function pickOrientation(o: Orientation): void {
  if (o === ORIENTATION) return;
  if (!window.confirm('切换画面方向后 avtryon 会重新加载，正在进行的实时生成会停止，摄像头要重新打开。现在切换吗？')) return;
  setOrientation(o);
  location.reload();
}
</script>

<template>
  <section class="settings">
    <h2>画面方向</h2>
    <div class="orientation" role="radiogroup" aria-label="画面方向">
      <label :class="{ on: ORIENTATION === 'landscape' }">
        <input type="radio" name="orientation" :checked="ORIENTATION === 'landscape'" @change="pickOrientation('landscape')" />
        <span>横屏 1280×720</span><small>OBS、腾讯会议、微信</small>
      </label>
      <label :class="{ on: ORIENTATION === 'portrait' }">
        <input type="radio" name="orientation" :checked="ORIENTATION === 'portrait'" @change="pickOrientation('portrait')" />
        <span>竖屏 720×1280</span><small>抖音直播</small>
      </label>
    </div>
    <p class="note">竖屏从摄像头画面中间裁出 9:16，横着放的普通摄像头会比横屏糊一些；直播软件里要选对应的分辨率。</p>
  </section>
</template>

<style>
.settings .orientation { display: flex; gap: 8px; margin: 8px 0; }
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
