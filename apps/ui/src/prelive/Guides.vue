<script setup lang="ts">
// Step-by-step guides for picking avtryon Camera in common streaming / meeting apps.
// Keep wording plain and avoid guessing exact menu labels when an app changes them often.
// Resolution steps follow the output orientation chosen in 设置 (orientation.ts).

type Guide = {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly tip?: string;
};

const GUIDES: readonly Guide[] = [
  {
    id: 'obs',
    name: 'OBS',
    summary: '添加「视频采集设备」并选 avtryon Camera',
    steps: [
      '先打开 avtryon 桌面版，打开摄像头并开始实时生成，确认画面正常。',
      '打开 OBS，在「来源」里点「+」，选择「视频采集设备」，新建并确定。',
      '在设备列表里选「avtryon Camera」。',
      '分辨率选 1280×720（横屏）或 720×1280（竖屏，在 avtryon「设置」里先切到竖屏），帧率保持 30 或默认，点确定。',
      '回到预览画面，把画面拖拉铺满画布即可。下次开播先开 avtryon，再开 OBS。',
    ],
    tip: '画面和声音对不上时，在「高级音频属性」里给麦克风加同步偏移（先试 200ms），再按实际延迟微调。',
  },
  {
    id: 'douyin',
    name: '抖音直播伴侣',
    summary: '在直播画面里添加摄像头并选 avtryon Camera',
    steps: [
      '先打开 avtryon 桌面版，打开摄像头并开始实时生成，确认画面正常。',
      '打开抖音直播伴侣，在直播画面编辑区添加摄像头素材。',
      '在视频或摄像头设置里，把设备选成「avtryon Camera」。',
      '抖音直播是竖屏的：先在 avtryon「设置」里切到竖屏，这里分辨率选 720×1280，再调整画面大小和位置。',
      '如果列表里看不到「avtryon Camera」，先确认 avtryon 桌面版开着，再重启抖音直播伴侣。',
    ],
  },
  {
    id: 'wemeet',
    name: '腾讯会议',
    summary: '在视频或摄像头设置里切换到 avtryon Camera',
    steps: [
      '先打开 avtryon 桌面版，打开摄像头并开始实时生成，确认画面正常。',
      '打开腾讯会议，进入视频或摄像头设置（入会后也可以点「开启视频」旁的小箭头）。',
      '在摄像头列表里选「avtryon Camera」。',
      '会议用横屏：如果设置里有分辨率选项，选 1280×720；没有就保持默认。',
      '在预览里确认画面正常后开启视频；若本地看着左右反了，在视频设置里关闭镜像预览（对方看到的是正常方向）。',
    ],
  },
];
</script>

<template>
  <section class="guides" aria-labelledby="guides-heading">
    <header class="guides-head">
      <h3 id="guides-heading">接入指引</h3>
      <p class="sub">在直播或会议软件里选「avtryon Camera」就能收到换装画面。</p>
    </header>

    <div class="accordion">
      <details v-for="g in GUIDES" :key="g.id" class="guide">
        <summary>
          <span class="name">{{ g.name }}</span>
          <span class="hint">{{ g.summary }}</span>
          <svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6 4l4 4-4 4" />
          </svg>
        </summary>
        <div class="body">
          <ol>
            <li v-for="(step, i) in g.steps" :key="i">{{ step }}</li>
          </ol>
          <p v-if="g.tip" class="tip">{{ g.tip }}</p>
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.guides {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.guides-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}

.guides-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.guides-head .sub {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.accordion {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-panel);
  overflow: hidden;
}

.guide {
  border-bottom: 1px solid var(--border-subtle);
}

.guide:last-child {
  border-bottom: 0;
}

.guide summary {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 10px 12px;
  cursor: pointer;
  list-style: none;
  user-select: none;
  transition: background var(--transition-fast);
}

.guide summary::-webkit-details-marker {
  display: none;
}

.guide summary:hover {
  background: var(--bg-surface-hover);
}

.guide .name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  min-width: 96px;
}

.guide .hint {
  flex: 1;
  color: var(--text-secondary);
  font-size: 12px;
}

.guide .chevron {
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: transform var(--transition-fast);
}

.guide[open] .chevron {
  transform: rotate(90deg);
}

.guide .body {
  padding: 4px 14px 12px 28px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-app);
}

.guide ol {
  margin: var(--space-2) 0 0;
  padding-left: 16px;
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.65;
}

.guide li + li {
  margin-top: var(--space-1);
}

.guide .tip {
  margin: var(--space-3) 0 0;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-left: 2px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}
</style>
