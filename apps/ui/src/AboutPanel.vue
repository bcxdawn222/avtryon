<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { ThirdPartyList } from './third-party';

// About and open-source licenses (docs/compliance.md sections 1-6). The list comes from third-party.json, which the
// build writes from what actually ships, so this page never names a component by hand. Read only: no export.
const version = __UI_VERSION__;
const list = ref<ThirdPartyList | null>(null);
const missing = ref(false);

const layers = [
  { key: 'ui', title: '界面（WebView2 页面）' },
  { key: 'host', title: '宿主程序' },
  { key: 'vcam', title: '虚拟摄像头' },
] as const;

const byLayer = computed(() =>
  layers.map((l) => ({ ...l, items: (list.value?.components ?? []).filter((c) => c.layer === l.key) })),
);

onMounted(async () => {
  try {
    const response = await fetch('./third-party.json');
    if (!response.ok) throw new Error(String(response.status));
    list.value = (await response.json()) as ThirdPartyList;
  } catch {
    // Only the dev server lacks it: the build writes third-party.json.
    missing.value = true;
  }
});
</script>

<template>
  <section class="about">
    <h2>关于 avtryon</h2>
    <p>实时换装客户端 v{{ version }}</p>

    <h3>AI 合成标识</h3>
    <p>avtryon 发给其他软件的每一帧画面，右上角都带「AI 合成」字样。标识由软件直接画进画面，对方在会议或直播里能看到。</p>

    <h3>开源组件</h3>
    <p v-if="missing" class="note">开发预览没有组件清单，构建后的版本里才有。</p>
    <template v-for="layer in byLayer" :key="layer.key">
      <h4 v-if="layer.items.length">{{ layer.title }}</h4>
      <details v-for="c in layer.items" :key="c.layer + c.name" class="component">
        <summary>{{ c.name }} <span class="meta">{{ c.version }} · {{ c.license }}</span></summary>
        <pre>{{ c.text }}</pre>
      </details>
    </template>

    <h3>运行环境（不在安装包里）</h3>
    <ul>
      <li v-for="r in list?.runtimes ?? []" :key="r.name"><strong>{{ r.name }}</strong>：{{ r.terms }}</li>
    </ul>
  </section>
</template>

<style>
.about {
  max-width: 960px;
  padding: var(--space-5) var(--space-6);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}

.about h2 {
  margin: 0 0 var(--space-1);
  font-size: 22px;
  font-weight: 600;
  color: var(--text-primary);
}

.about h3 {
  margin: var(--space-6) 0 var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-subtle);
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.about h4 {
  margin: var(--space-4) 0 var(--space-2);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.about p {
  margin: 0 0 var(--space-2);
  color: var(--text-secondary);
  line-height: 1.6;
}

.about ul {
  margin: var(--space-2) 0 0;
  padding-left: 20px;
  color: var(--text-secondary);
  display: grid;
  gap: var(--space-2);
}

.about li strong {
  color: var(--text-primary);
}

.about .note,
.about .meta {
  color: var(--text-muted);
  font-size: 13px;
}

.component {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  margin: var(--space-2) 0;
  padding: 10px var(--space-3);
  transition: border-color var(--transition-fast);
}

.component:hover {
  border-color: var(--border-default);
}

.component summary {
  cursor: pointer;
  color: var(--text-primary);
  font-weight: 500;
}

.component pre {
  margin: var(--space-3) 0 0;
  padding: var(--space-3);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-app);
  white-space: pre-wrap;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
  max-height: 320px;
  overflow: auto;
}
</style>
