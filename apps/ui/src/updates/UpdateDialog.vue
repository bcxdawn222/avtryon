<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { fetchArchive, type Release } from './updates';

const props = defineProps<{ release: Release }>();
const emit = defineEmits<{ dismiss: [] }>();
const dialog = ref<HTMLDialogElement>();
const state = ref<'ready' | 'loading' | 'saved' | 'failed'>('ready');
const controller = new AbortController();

onMounted(() => dialog.value?.showModal());
onUnmounted(() => controller.abort());

async function download(): Promise<void> {
  state.value = 'loading';
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
    const archive = await fetchArchive(props.release, signal);
    signal.throwIfAborted();
    const link = document.createElement('a');
    link.download = props.release.filename;
    link.href = URL.createObjectURL(archive);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    state.value = 'saved';
  } catch {
    state.value = 'failed';
  }
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="update-title" @cancel.prevent="emit('dismiss')">
    <header>
      <img src="../assets/avtryon.svg" alt="" width="40" height="40" />
      <div><span>幻映 Live</span><h2 id="update-title">发现新版本 v{{ release.version }}</h2></div>
    </header>
    <ul v-if="release.notes.length">
      <li v-for="(note, i) in release.notes" :key="i">{{ note }}</li>
    </ul>
    <p v-else>幻映 Live 已发布新版本。</p>
    <p v-if="state === 'failed'" role="alert">下载或校验失败，未保存更新包。请稍后重试。</p>
    <p v-else-if="state === 'saved'" role="status">校验通过。保存后退出旧版，解压到新目录，运行 register-camera.cmd，再打开 app\avtryon.exe。</p>
    <p v-else>下载并校验更新包后需手动安装，不会自动重启。</p>
    <footer>
      <button type="button" @click="emit('dismiss')">{{ state === 'loading' ? '取消下载' : state === 'saved' ? '知道了' : '稍后' }}</button>
      <button v-if="state !== 'saved'" type="button" class="primary" :disabled="state === 'loading'" @click="download">
        {{ state === 'loading' ? '下载校验中…' : '立即更新' }}
      </button>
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
