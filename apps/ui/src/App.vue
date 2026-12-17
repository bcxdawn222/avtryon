<script setup lang="ts">
import { computed, ref } from 'vue';
import AboutPanel from './AboutPanel.vue';
import AccountPanel from './AccountPanel.vue';
import { camera } from './camera/camera';
import ConsentForm from './consent/ConsentForm.vue';
import { consent } from './consent/consent';
import { inHost } from './host';
import { drawn, sharedWithHost } from './output';
import PreviewPanel from './PreviewPanel.vue';
import PreliveCheck from './prelive/PreliveCheck.vue';
import SettingsPanel from './SettingsPanel.vue';
import LibraryPanel from './tryon/LibraryPanel.vue';
import { tryon } from './tryon/tryon';

// Shell after the Orca desktop app (owner 2026-12-17): a sidebar with the page list and the material library, the
// page on the right, and a status bar at the bottom.

type Tab = 'preview' | 'prelive' | 'account' | 'settings' | 'about';
const version = __UI_VERSION__;
const tab = ref<Tab>('preview');
const granted = computed(() => consent.state.value.kind === 'granted');
const PAGES: { id: Tab; label: string; icon: string }[] = [
  { id: 'preview', label: '画面', icon: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h10A1.5 1.5 0 0 1 16 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 3 17.5v-11ZM16 10l5-3v10l-5-3' },
  { id: 'prelive', label: '开播检查', icon: 'M9 12l2 2 4-4M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z' },
  { id: 'account', label: '会员中心', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0' },
  { id: 'settings', label: '设置', icon: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4' },
  { id: 'about', label: '关于', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 8h.01' },
];

const cameraText = computed(() => {
  const s = camera.status.value;
  return s.kind === 'on' ? '摄像头已开' : s.kind === 'opening' ? '正在打开摄像头' : s.kind === 'off' ? '摄像头没开' : '摄像头有问题';
});
const live = computed(() => tryon.status.value.kind === 'on' && tryon.status.value.fresh);
const busy = computed(() => tryon.status.value.kind === 'starting' || (tryon.status.value.kind === 'on' && !tryon.status.value.fresh));
const tryonText = computed(() => (live.value ? '实时生成中' : busy.value ? '正在连接' : tryon.status.value.kind === 'failed' ? '生成出错' : '未生成'));
</script>

<template>
  <div class="app">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">av</span>
        <span>avtryon</span>
      </div>
      <nav class="pages" aria-label="页面">
        <button v-for="p in PAGES" :key="p.id" type="button" :class="{ on: tab === p.id }" :aria-current="tab === p.id ? 'page' : undefined" @click="tab = p.id">
          <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="p.icon" /></svg>
          <span>{{ p.label }}</span>
        </button>
      </nav>
      <template v-if="granted">
        <h2 class="section">素材</h2>
        <LibraryPanel />
      </template>
    </aside>
    <main class="page">
      <ConsentForm v-if="tab === 'preview' && !granted" />
      <!-- v-show keeps the preview mounted while consent holds: the output loop and its canvas run whichever page is open. -->
      <PreviewPanel v-if="granted" v-show="tab === 'preview'" />
      <PreliveCheck v-if="tab === 'prelive'" />
      <AccountPanel v-if="tab === 'account'" />
      <SettingsPanel v-if="tab === 'settings'" />
      <AboutPanel v-if="tab === 'about'" />
    </main>
    <footer class="statusbar">
      <span class="item"><span class="dot" :class="{ ok: camera.status.value.kind === 'on' }" aria-hidden="true" />{{ cameraText }}</span>
      <span class="item"><span class="dot" :class="{ ok: live, warn: busy, err: tryon.status.value.kind === 'failed' }" aria-hidden="true" />{{ tryonText }}</span>
      <span class="item">{{ sharedWithHost ? 'avtryon Camera 输出中' : '只在本页预览' }}</span>
      <span class="item" v-if="drawn">输出：{{ { camera: '摄像头', result: '换装', test: '测试卡', connecting: '连接卡', paused: '暂停卡' }[drawn] }}</span>
      <span class="spacer" />
      <span class="item">{{ inHost() ? '桌面版' : '浏览器预览' }} · v{{ version }}</span>
    </footer>
  </div>
</template>

<style>
body { margin: 0; }
.app {
  display: grid; grid-template-columns: 288px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) 26px;
  height: 100vh; background: var(--bg-app); color: var(--text-primary);
}
.sidebar {
  grid-row: 1; display: flex; flex-direction: column; min-height: 0; overflow-y: auto;
  padding: 10px 8px; background: var(--bg-panel); border-right: 1px solid var(--border-subtle);
}
.brand { display: flex; align-items: center; gap: 8px; padding: 4px 8px 12px; font-size: 14px; font-weight: 600; }
.brand-mark {
  display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px;
  border-radius: var(--radius-sm); background: var(--primary-bg); color: var(--primary-text); font-size: 11px; font-weight: 700;
}
.pages { display: flex; flex-direction: column; gap: 1px; }
.pages button {
  display: flex; align-items: center; gap: 10px; height: 30px; padding: 0 8px; border: 0; border-radius: var(--radius-sm);
  background: none; color: var(--text-secondary); font: inherit; text-align: left; cursor: pointer;
}
.pages button:hover { background: var(--bg-surface-hover); color: var(--text-primary); }
.pages button.on { background: var(--bg-surface-active); color: var(--text-primary); }
.sidebar .section {
  margin: 18px 8px 6px; color: var(--text-muted); font-size: 11px; font-weight: 600; letter-spacing: 0.04em;
}
/* The library is a panel elsewhere; in the sidebar it is part of the column. */
.sidebar .library { flex: 1; min-height: 0; padding: 0 2px; border: 0; border-radius: 0; background: none; box-shadow: none; }
.page { grid-row: 1; min-width: 0; min-height: 0; overflow-y: auto; padding: 18px 24px; }
.statusbar {
  grid-column: 1 / -1; display: flex; align-items: center; gap: 16px; padding: 0 12px;
  background: var(--bg-panel); border-top: 1px solid var(--border-subtle); color: var(--text-muted); font-size: 12px;
}
.statusbar .item { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.statusbar .spacer { flex: 1; }
.statusbar .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
.statusbar .dot.ok { background: var(--success); }
.statusbar .dot.warn { background: var(--warning); }
.statusbar .dot.err { background: var(--danger); }
</style>
