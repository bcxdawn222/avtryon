<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import AboutPanel from './AboutPanel.vue';
import AccountPanel from './AccountPanel.vue';
import { initVoice, VOICE_STORAGE_KEY } from './audio/voice';
import { camera } from './camera/camera';
import { inHost } from './host';
import { drawn, sharedWithHost } from './output';
import PreviewPanel from './PreviewPanel.vue';
import PreliveCheck from './prelive/PreliveCheck.vue';
import SettingsPanel from './SettingsPanel.vue';
import LibraryPanel from './tryon/LibraryPanel.vue';
import { recording } from './recording';
import UpdateDialog from './updates/UpdateDialog.vue';
import { useUpdates } from './updates/updates';
import { tryon } from './tryon/tryon';

type Tab = 'preview' | 'prelive' | 'account' | 'settings' | 'about';
const version = __UI_VERSION__;
const tab = ref<Tab>('preview');
const liveMode = ref(localStorage.getItem('avtryon.liveMode') === '1');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function moveHighlight(event: PointerEvent): void {
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || button.disabled || event.pointerType === 'touch' || reducedMotion.matches) return;
  button.style.setProperty('--glint-x', `${event.offsetX}px`);
  button.style.setProperty('--glint-y', `${event.offsetY}px`);
}

function toggleLiveMode(): void {
  liveMode.value = !liveMode.value;
  try { localStorage.setItem('avtryon.liveMode', liveMode.value ? '1' : '0'); } catch { /* storage unavailable */ }
}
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

const updateBlocked = () =>
  liveMode.value || recording.value || live.value || busy.value || ['opening', 'on'].includes(camera.status.value.kind);
const { available, dialog, notice, dismiss, checking, message, check } = useUpdates(updateBlocked);

async function openUpdate(): Promise<void> {
  await check();
  if (!dialog.value) tab.value = 'about';
}

onMounted(() => {
  // Resume the saved virtual-microphone route even when the settings page was not opened this launch.
  try {
    const saved = JSON.parse(localStorage.getItem(VOICE_STORAGE_KEY) ?? '{}') as { enabled?: boolean };
    if (saved.enabled === true) void initVoice();
  } catch {
    // Broken storage: the voice panel will ask again when opened.
  }
});
</script>

<template>
  <div class="app" :class="{ live: liveMode }" @pointermove="moveHighlight">
    <header class="studio-bar">
      <div class="brand">
        <img src="./assets/avtryon.svg" alt="" width="32" height="32" />
        <span>幻映 Live</span>
      </div>
      <nav class="pages" aria-label="页面">
        <button v-for="p in PAGES" :key="p.id" type="button" :class="{ on: tab === p.id }" :aria-current="tab === p.id ? 'page' : undefined" @click="tab = p.id">
          <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="p.icon" /></svg>
          <span>{{ p.label }}</span>
        </button>
      </nav>
      <button v-if="available" class="update-badge" type="button" :disabled="checking" @click="openUpdate">可更新 v{{ available.version }}</button>
      <button v-if="tab === 'preview'" class="mode-toggle" type="button" :aria-pressed="liveMode" @click="toggleLiveMode">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path :d="liveMode ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'" />
        </svg>
        {{ liveMode ? '退出开播模式' : '开播模式' }}
      </button>
    </header>
    <aside v-if="notice" class="update-notice" aria-label="版本更新">
      <div role="status"><strong>发现新版本 v{{ notice.version }}</strong><small>使用结束后会提醒你更新</small></div>
      <button type="button" :disabled="checking" @click="openUpdate">查看</button>
      <button type="button" @click="dismiss">稍后</button>
    </aside>
    <UpdateDialog v-if="dialog" :release="dialog" :is-busy="updateBlocked" @dismiss="dismiss" />
    <LibraryPanel />
    <main class="page" :class="{ studio: tab === 'preview' }">
      <!-- v-show keeps the preview mounted: the output loop and its canvas run whichever page is open. -->
      <PreviewPanel v-show="tab === 'preview'" />
      <PreliveCheck v-if="tab === 'prelive'" />
      <AccountPanel v-if="tab === 'account'" />
      <SettingsPanel v-if="tab === 'settings'" />
      <AboutPanel v-if="tab === 'about'" :checking="checking" :message="message" @check="check()" />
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
  --rail: clamp(248px, 26vw, 384px);
  --gutter: clamp(8px, 0.9vw, 16px);
  display: grid; height: 100vh; min-height: 480px;
  grid-template-columns: var(--rail) minmax(0, 1fr); grid-template-rows: 60px minmax(0, 1fr) 30px;
  column-gap: var(--gutter); padding: 0 var(--gutter); background: var(--bg-app);
}
.studio-bar, .brand, .pages, .studio-bar button, .statusbar, .statusbar .item { display: flex; align-items: center; }
.studio-bar { grid-column: 1 / -1; gap: 10px; padding: 0 6px; }
.brand { gap: 8px; margin-right: 16px; white-space: nowrap; font: 700 20px 'Segoe UI', 'Microsoft YaHei UI', sans-serif; }
.brand span { background: linear-gradient(105deg, #fff 38%, #cab5ff 90%); background-clip: text; color: transparent; }
@media (forced-colors: active) { .brand span { color: CanvasText; } }
.pages { gap: 4px; margin-right: auto; }
.studio-bar button {
  height: 36px; gap: 7px; padding: 0 14px; border: 1px solid transparent; border-radius: var(--radius-pill);
  background: none; color: var(--text-secondary); font: inherit; cursor: pointer;
}
.studio-bar button:hover { background: var(--bg-surface); color: var(--text-primary); }
.studio-bar .on, .studio-bar .mode-toggle {
  color: var(--text-primary); background: #313135; border-color: transparent;
}
.studio-bar .mode-toggle:hover { background: var(--bg-surface-hover); }
.studio-bar .update-badge, .app.live .mode-toggle { color: var(--highlight); border-color: var(--accent-border); }
.update-notice {
  position: fixed; right: 16px; top: 126px; z-index: 10; pointer-events: none; display: flex; align-items: center; gap: 8px;
  max-width: calc(100vw - 32px); padding: 14px 16px; border: 1px solid var(--accent-border); border-radius: 18px;
  background: var(--bg-elevated); color: var(--text-primary); box-shadow: 0 12px 36px #0006;
}
.update-notice small { display: block; color: var(--text-secondary); margin: 4px 8px 0 0; }
.update-notice button { pointer-events: auto; border: none; border-radius: var(--radius-pill); padding: 7px 12px; background: var(--bg-surface); color: inherit; font: inherit; cursor: pointer; white-space: nowrap; }
.update-notice button:first-of-type { background: var(--highlight); color: var(--primary-text); }
.update-notice button:hover { filter: brightness(1.15); }
@media (prefers-reduced-motion: no-preference) {
  .update-notice { animation: update-in .2s ease-out; }
  @keyframes update-in { from { opacity: 0; transform: translateY(-8px); } }
}
.page { min-width: 0; overflow-y: auto; padding: 20px 24px; border-radius: var(--panel-radius); background: var(--bg-panel); }
.page.studio { padding: 0; background: none; }
.statusbar { grid-column: 1 / -1; gap: 16px; padding: 0 6px; color: var(--text-muted); font-size: 12px; }
.statusbar .item { gap: 6px; white-space: nowrap; }
.statusbar .spacer { flex: 1; }
.statusbar .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-muted); }
.statusbar .dot.ok { background: var(--success); }
.statusbar .dot.warn { background: var(--warning); }
.statusbar .dot.err { background: var(--danger); }
@media (max-width: 960px) {
  .brand { margin-right: 0; }
  .studio-bar, .pages { gap: 2px; }
  .studio-bar button { padding: 0 8px; }
  .statusbar { gap: 8px; font-size: 11px; }
}
@media (max-width: 790px) {
  .brand span, .pages svg, .statusbar .item:last-child { display: none; }
  .app { --rail: 220px; }
  .studio-bar { overflow-x: auto; white-space: nowrap; }
}
</style>
