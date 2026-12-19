<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import DesktopAccess from './DesktopAccess.vue';
import AccountPanel from '../AccountPanel.vue';
import { camera, cameraSupported, type CameraFacing } from '../camera/camera';
import { cameraVideo } from '../camera/feed';
import { api, messageOf } from '../tryon/api';
import { drawingContext } from '../tryon/frame-source';
import { checkStartBalance } from '../tryon/guard';
import { chosen, me, refresh } from '../tryon/library';
import LibraryPanel from '../tryon/LibraryPanel.vue';
import LoginDialog from '../tryon/LoginDialog.vue';
import SessionGuard from '../tryon/SessionGuard.vue';
import { tryon } from '../tryon/tryon';

const { signedIn } = api;
const { status: capture } = camera;
const { status, resultVideo, phase } = tryon;
const account = ref(false);
const loading = ref(true);
const problem = ref('');
const facing = ref<CameraFacing>('user');
const ready = ref(false);
const checking = ref(false);
const stage = ref<HTMLElement>();
const running = computed(() => status.value.kind === 'starting' || status.value.kind === 'on');
const result = computed(() => status.value.kind === 'on' && status.value.fresh);
const small = ref(false);
const smallError = ref('');
const canFloat = document.pictureInPictureEnabled && typeof resultVideo.requestPictureInPicture === 'function';
function syncSmall() {
  small.value = document.pictureInPictureElement === resultVideo;
  smallError.value = '';
}
async function toggleSmall() {
  try {
    if (document.pictureInPictureElement === resultVideo) await document.exitPictureInPicture();
    else if (result.value) await resultVideo.requestPictureInPicture();
    syncSmall();
  } catch {
    smallError.value = '浏览器未允许小窗播放，请在当前页观看。';
  }
}
watch(running, active => {
  smallError.value = '';
  if (!active && document.pictureInPictureElement === resultVideo) void toggleSmall();
});
const phases = {
  check: [1, '核对剩余时长'], previous: [1, '结束上次试穿'], ticket: [2, '获取试穿授权'],
  prepare: [3, '准备视频'], connect: [4, '连接实时服务'], generate: [5, '等待试穿结果'], play: [6, '播放试穿画面'],
} as const;
const progress = computed(() => phases[checking.value ? 'check' : phase.value]);
const seconds = ref(0);
watch(() => checking.value || status.value.kind === 'starting', (pending, _, onCleanup) => {
  if (!pending) return;
  const started = performance.now();
  seconds.value = 0;
  const timer = setInterval(() => { seconds.value = Math.floor((performance.now() - started) / 1000); }, 1000);
  onCleanup(() => clearInterval(timer));
});
const hasCamera = cameraSupported();
function canConstructRtc(): boolean {
  if (typeof RTCPeerConnection !== 'function') return false;
  try {
    const peer = new RTCPeerConnection({ iceServers: [] });
    peer.close();
    return true;
  } catch {
    return false;
  }
}
function canConstructVideoFrame(): boolean {
  if (typeof VideoFrame !== 'function') return false;
  try {
    const frame = new VideoFrame(new Uint8Array(4), { format: 'RGBA', codedWidth: 1, codedHeight: 1, timestamp: 0 });
    frame.close();
    return true;
  } catch {
    return false;
  }
}
function canDrawFrame(): boolean {
  try {
    drawingContext({ width: 1, height: 1 });
    return true;
  } catch {
    return false;
  }
}
function videoIssue(initial = false): string {
  if (!hasCamera) return '当前浏览器无法访问摄像头，请在 Safari 或 Chrome 中打开。';
  const missing: string[] = [];
  if (!canConstructRtc()) missing.push('实时视频连接');
  if (!canConstructVideoFrame()) missing.push('视频帧处理');
  if (!canDrawFrame()) missing.push('画面绘制');
  if (typeof cameraVideo.requestVideoFrameCallback !== 'function') missing.push('画面更新检测');
  if (!missing.length) return '';
  const names = missing.join('、');
  return initial ? `打开页面时缺少${names}。打开摄像头后会重新检测。`
    : `当前缺少${names}。请换用其他浏览器或设备试穿。`;
}
const unavailable = ref(videoIssue(true));
const cameraErrors = {
  denied: '摄像头权限未开启。请在网站设置中允许使用摄像头后重试。',
  notFound: '未找到这个摄像头，请切换镜头或检查设备。',
  busy: '摄像头被占用，请关闭其他拍摄应用后重试。',
  other: '摄像头启动失败，请在 Safari 或 Chrome 中重试。',
};
const hint = computed(() => {
  if (capture.value.kind === 'failed') return cameraErrors[capture.value.reason];
  if (capture.value.kind === 'lost') return '摄像头已断开，请重新打开。';
  if (status.value.kind === 'failed') return problem.value || status.value.message;
  return problem.value || unavailable.value;
});

function release() {
  tryon.stop();
  camera.close();
}
function visibility() {
  if (!signedIn.value) return;
  if (document.hidden) {
    if (!running.value && !checking.value) release();
    return;
  }
  if (!running.value) {
    void refresh();
    return;
  }
  for (const video of [cameraVideo, resultVideo]) {
    const stream = video.srcObject;
    if (stream && video.paused) void video.play().catch(() => {
      if (video.srcObject !== stream || !running.value) return;
      release();
      problem.value = '恢复视频失败，请重新打开摄像头。';
    });
  }
}
function layout() {
  const view = window.visualViewport;
  if (!view || view.scale !== 1) return;
  document.documentElement.style.setProperty('--visible', `${view.height}px`);
  document.documentElement.style.setProperty('--offset', `${view.offsetTop}px`);
}
watch(stage, node => node?.append(cameraVideo, resultVideo), { flush: 'post' });
watch(running, async (active, _, onCleanup) => {
  const closing = tryon.closing;
  if (active || !closing) return;
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  const obsolete = () => cancelled || !signedIn.value || document.hidden || account.value;
  const unconfirmed = '未确认试穿是否已停止，请先查看会员中心的使用记录。';
  await closing;
  if (obsolete()) return;
  // The SDK can resolve close even when its DELETE failed. Check the account without stopping other tabs.
  try {
    const usage = await api.usage();
    if (obsolete()) return;
    if (me.value) me.value = { ...me.value, balanceMs: usage.balanceMs };
    if (usage.sessions.some(s => s.state === 'open')) problem.value = unconfirmed;
  } catch {
    if (!obsolete()) problem.value = unconfirmed;
  }
});
watch(signedIn, active => {
  problem.value = '';
  if (active) return;
  release();
  account.value = false;
});
watch(capture, async state => {
  ready.value = false;
  cameraVideo.srcObject = state.kind === 'on' ? state.stream : null;
  if (state.kind !== 'on') return;
  try {
    await cameraVideo.play();
    if (capture.value !== state) return;
    unavailable.value = videoIssue();
    ready.value = true;
  } catch {
    if (capture.value !== state) return;
    release();
    problem.value = '无法播放预览，请重新打开摄像头。';
  }
});
function open(side: CameraFacing) {
  problem.value = '';
  facing.value = side;
  void camera.open(undefined, side);
}
async function start() {
  problem.value = '';
  checking.value = true;
  try {
    me.value = await api.me();
    const check = checkStartBalance(me.value.balanceMs);
    unavailable.value = videoIssue();
    if (!check.allowed) problem.value = check.message;
    else if (!unavailable.value && ready.value && capture.value.kind === 'on' && chosen.value && signedIn.value && !account.value) {
      void tryon.start(chosen.value);
    }
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    checking.value = false;
  }
}
function switchPage() {
  if (!account.value) release();
  account.value = !account.value;
  if (!account.value) void refresh();
}
onMounted(async () => {
  layout();
  window.visualViewport?.addEventListener('resize', layout);
  window.visualViewport?.addEventListener('scroll', layout);
  resultVideo.addEventListener('enterpictureinpicture', syncSmall);
  resultVideo.addEventListener('leavepictureinpicture', syncSmall);
  window.addEventListener('pagehide', release);
  document.addEventListener('visibilitychange', visibility);
  try {
    await api.restore();
    if (signedIn.value) await refresh();
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    loading.value = false;
  }
});
onUnmounted(() => {
  window.visualViewport?.removeEventListener('resize', layout);
  window.visualViewport?.removeEventListener('scroll', layout);
  resultVideo.removeEventListener('enterpictureinpicture', syncSmall);
  resultVideo.removeEventListener('leavepictureinpicture', syncSmall);
  window.removeEventListener('pagehide', release);
  document.removeEventListener('visibilitychange', visibility);
  release();
});
</script>

<template>
  <main v-if="loading || !signedIn" class="welcome">
    <img src="../assets/avtryon.svg" alt="" width="80" height="80" />
    <h1>幻映 Live</h1>
    <p v-if="loading" role="status">正在确认登录…</p>
    <template v-else>
      <p>实时试穿</p>
      <LoginDialog />
      <p v-if="problem" role="alert">{{ problem }}</p>
    </template>
  </main>
  <div v-else class="web-shell">
    <header class="web-head">
      <img src="../assets/avtryon.svg" alt="" width="30" height="30" />
      <strong>幻映 Live</strong>
      <button :disabled="running || checking" @click="switchPage">{{ account ? '返回试穿' : '会员中心' }}</button>
    </header>
    <template v-if="account">
      <DesktopAccess />
      <AccountPanel />
    </template>
    <main v-else class="workbench">
      <section class="studio-web" aria-label="实时试穿">
        <div ref="stage" class="stage" :class="{ result, mirror: facing === 'user' }">
          <button v-if="capture.kind !== 'on'" class="action" :disabled="capture.kind === 'opening' || !hasCamera" @click="open(facing)">
            {{ capture.kind === 'opening' ? '等待授权…' : '打开摄像头' }}
          </button>
          <div v-else-if="checking || status.kind === 'starting'" class="try-progress">
            <div><strong role="status">{{ progress[1] }}</strong><time>已用 {{ seconds }} 秒</time></div>
            <div role="progressbar" :aria-label="progress[1]" aria-valuemin="0" aria-valuemax="7" :aria-valuenow="progress[0]"
              :aria-valuetext="progress[1]"><i :style="{ width: `${progress[0] / 7 * 100}%` }" /></div>
            <small>连接服务后计时，切到后台仍计时</small>
          </div>
          <span v-else-if="running && !result" role="status">试穿画面中断，等待恢复…</span>
          <span v-else-if="hint" class="notice-web" role="alert">{{ hint }}</span>
          <button v-if="capture.kind === 'on' && !running" class="close-camera" aria-label="关闭摄像头" @click="release">×</button>
        </div>
        <div class="controls">
          <button v-if="running" :disabled="!canFloat || (!small && !result)" @click="toggleSmall">
            {{ !canFloat ? '不支持小窗' : small ? '收起小窗' : '小窗看' }}
          </button>
          <button v-else :disabled="!hasCamera || checking || capture.kind === 'opening'" @click="open(facing === 'user' ? 'environment' : 'user')">
            {{ facing === 'user' ? '切至后置' : '切至前置' }}
          </button>
          <button v-if="running" class="stop" @click="tryon.stop()">停止试穿</button>
          <button v-else class="action" :disabled="!ready || !chosen || !!unavailable || checking" @click="start">开始试穿</button>
        </div>
        <p v-if="hint && capture.kind !== 'on'" class="notice-web" role="alert">{{ hint }}</p>
        <p v-if="running && smallError" class="notice-web" role="alert">{{ smallError }}</p>
        <SessionGuard />
      </section>
      <LibraryPanel />
    </main>
  </div>
</template>
