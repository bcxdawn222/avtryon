<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { api, messageOf } from '../tryon/api';

const code = ref('');
const notice = ref('');
const busy = ref(false);
let timer: number | undefined;

async function access(revoke: boolean) {
  if (busy.value || (revoke && !window.confirm('将停止本账号所有旧版桌面的试穿并退出旧版登录，确定继续？'))) return;
  busy.value = true;
  window.clearTimeout(timer);
  code.value = notice.value = '';
  try {
    if (revoke) {
      await api.revokeDesktop();
      notice.value = '已撤销旧版桌面授权和未用登录码。';
    } else {
      code.value = (await api.desktopCode()).code;
      timer = window.setTimeout(() => { code.value = ''; }, 120_000);
    }
  } catch (error) {
    notice.value = messageOf(error);
  } finally {
    busy.value = false;
  }
}
onUnmounted(() => window.clearTimeout(timer));
</script>

<template>
  <details class="desktop-access">
    <summary>旧版桌面登录码</summary>
    <p>网页登录后 5 分钟内领取。请在 2 分钟内填入自己电脑的「邀请码」框，仅用一次，不要转发。</p>
    <output v-if="code" aria-label="一次性登录码">{{ code }}</output>
    <button :disabled="busy" @click="access(false)">{{ code ? '重新领取' : '领取登录码' }}</button>
    <button :disabled="busy" @click="access(true)">撤销旧版授权</button>
    <p>电脑登录有效 12 小时。旧版退出只清除本机记录，换机或遗失时请在此撤销。</p>
    <p v-if="notice" role="status">{{ notice }}</p>
  </details>
</template>

<style scoped>
.desktop-access { max-width: 960px; margin: 0 auto 12px; border-radius: 16px; padding: 0 14px; background: var(--glass-face), #262631; }
summary { cursor: pointer; line-height: 44px; }
p { color: var(--text-secondary); margin: 0; padding: 4px 0 12px; line-height: 1.5; }
output { display: block; user-select: all; -webkit-user-select: all; font: 20px monospace; margin: 4px 0 12px; }
button { border: none; color: inherit; border-radius: 20px; background: #544377; padding: 0 14px; min-height: 42px; margin: 0 6px 8px 0; }
button + button { background: #393842; }
</style>
