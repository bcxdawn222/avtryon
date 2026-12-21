<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { isUpdateAvailable, isUpdateStatus, postToHost, type UpdateStatus } from '../host';
import type { Release } from './updates';

const props = defineProps<{ release: Release; isBusy: () => boolean }>();
const emit = defineEmits<{ dismiss: [] }>();
const dialog = ref<HTMLDialogElement>();
const stage = ref<UpdateStatus['stage'] | 'ready' | 'pending'>('ready');
const message = ref('');
const pending = computed(() => stage.value === 'pending');
const locked = computed(() => !pending.value && stage.value !== 'ready' && stage.value !== 'failed');
const labels = {
  ready: '立即更新', pending: '正在准备…', downloading: '正在下载…',
  checking: '正在校验…', installing: '正在安装…', failed: '重试',
};
let probeId: string | undefined;
let probeTimer: number | undefined;
let bridge: HostWebView | undefined;

function clearProbe(): void {
  window.clearTimeout(probeTimer);
  probeId = undefined;
}

function detach(): void {
  clearProbe();
  bridge?.removeEventListener('message', onMessage);
  bridge = undefined;
}

function dismiss(): void {
  if (locked.value) return;
  detach();
  emit('dismiss');
}

function fail(reason: string): void {
  detach();
  stage.value = 'failed';
  message.value = reason;
}

function onMessage({ data }: MessageEvent<unknown>): void {
  if (pending.value) {
    if (!isUpdateAvailable(data) || data.id !== probeId) return;
    if (props.isBusy()) return fail('请先停止生成和录制、关闭摄像头并退出开播模式，再更新。');
    if (bridge !== window.chrome?.webview) return fail('桌面更新服务已断开，请重试。');
    clearProbe();
    stage.value = 'downloading';
    const { version, sha256 } = props.release;
    try {
      postToHost({ t: 'installUpdate', version, sha256 });
    } catch {
      fail('无法启动桌面更新，请重试。');
    }
    return;
  }
  if (!locked.value || !isUpdateStatus(data)) return;
  if (data.stage === 'failed') return fail(data.message);
  stage.value = data.stage;
  message.value = data.message;
}

function probe(): void {
  if (pending.value || locked.value || props.isBusy()) return;
  const view = window.chrome?.webview;
  if (!view?.postMessage || !view.addEventListener || !view.removeEventListener) {
    return fail('无法连接桌面更新服务，请在幻映 Live 桌面版中重试。');
  }
  stage.value = 'pending';
  message.value = '';
  try {
    probeId = crypto.randomUUID();
    view.addEventListener('message', onMessage);
    bridge = view;
    // Only the side-effect-free probe may expire. Once sent, installation belongs to the host.
    probeTimer = window.setTimeout(() => fail('桌面更新服务未响应，请重试或稍后再试。'), 10_000);
    postToHost({ t: 'probeUpdate', id: probeId });
  } catch {
    fail('无法启动桌面更新，请重试。');
  }
}

// Disabling both buttons can move focus to the document, outside the dialog.
function blockKeys(event: KeyboardEvent): void {
  if (!locked.value) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

onMounted(() => {
  dialog.value?.showModal();
  window.addEventListener('keydown', blockKeys, true);
  window.addEventListener('keyup', blockKeys, true);
});
onBeforeUnmount(() => {
  detach();
  window.removeEventListener('keydown', blockKeys, true);
  window.removeEventListener('keyup', blockKeys, true);
});
</script>

<template>
  <dialog ref="dialog" aria-labelledby="update-title" @cancel.prevent="dismiss">
    <header>
      <img src="../assets/avtryon.svg" alt="" width="40" height="40" />
      <div><span>幻映 Live</span><h2 id="update-title">发现新版本 v{{ release.version }}</h2></div>
    </header>
    <ul v-if="release.notes.length">
      <li v-for="(note, i) in release.notes" :key="i">{{ note }}</li>
    </ul>
    <p v-else>幻映 Live 已发布新版本。</p>
    <p v-if="pending || locked" role="status">{{ message || labels[stage] }}</p>
    <p v-else-if="isBusy()" role="alert">请先停止生成和录制、关闭摄像头并退出开播模式，再更新。</p>
    <p v-else-if="stage === 'failed'" role="alert">{{ message || '更新失败，请重试。' }}</p>
    <p v-else>更新时会自动退出并重新打开幻映 Live。</p>
    <footer>
      <button type="button" :disabled="locked" @click="dismiss">稍后</button>
      <button type="button" class="primary" :disabled="pending || locked || isBusy()" @click="probe">{{ labels[stage] }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(416px, 94vw); max-height: 90vh; padding: 26px; border-radius: 26px; color: var(--text-primary);
  background: radial-gradient(ellipse at 25% -20%, #a385ff39, transparent 52%), linear-gradient(145deg, #282831fa, #15151bf7);
  border: 1px solid #ffffff26; box-shadow: inset 0 1px #ffffff21, 0 22px 70px #0009;
}
dialog::backdrop { background: #070710a1; backdrop-filter: blur(7px); }
header, footer { display: flex; align-items: center; gap: 12px; }
header span { color: var(--highlight); }
h2 { font-size: 19px; margin: 0; }
ul { max-height: 34vh; overflow: auto; overflow-wrap: anywhere; padding-left: 20px; margin: 20px 0; line-height: 1.9; font-size: 14px; }
li::marker { color: var(--highlight); }
p { color: var(--text-secondary); }
p[role=alert] { color: var(--danger); }
footer { justify-content: flex-end; margin-top: 22px; }
button { color: inherit; font: inherit; border: 0; border-radius: var(--radius-pill); padding: 9px 20px; background: var(--glass-face); box-shadow: var(--glass-rim); cursor: pointer; }
.primary { background: linear-gradient(175deg, #fff, #dedcef); color: #191823; font-weight: 600; }
button:enabled:hover { filter: brightness(1.15); }
button:disabled { opacity: .65; cursor: wait; }
</style>
