<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { api, ApiError, messageOf, type LoginFields, type LoginPuzzle } from './api';
import { signIn } from './library';

type Mode = LoginFields['mode'];
const modes: { id: Mode; label: string }[] = [
  { id: 'password', label: '账号登录' }, { id: 'bind', label: '首次绑定' }, { id: 'invite', label: '未绑定试用' },
];
const dialog = ref<HTMLDialogElement>();
const mode = ref<Mode>('password');
const username = ref('');
const password = ref('');
const confirm = ref('');
const code = ref('');
const remember = ref(__API_BASE__ !== '/avtryon/api');
const puzzle = shallowRef<LoginPuzzle>();
const offset = ref(0);
const fetching = ref(false);
const submitting = ref(false);
const problem = ref('');
let request = 0;
const ready = computed(() => puzzle.value && offset.value > 0 && !submitting.value
  && (mode.value === 'invite' || (username.value.trim() && password.value))
  && (mode.value === 'password' || code.value.trim())
  && (mode.value !== 'bind' || confirm.value));

async function reload(message = '') {
  const current = ++request;
  puzzle.value = undefined;
  offset.value = 0;
  problem.value = message;
  fetching.value = true;
  try {
    const result = await api.puzzle(mode.value);
    if (request === current) puzzle.value = result;
  } catch (error) {
    if (request !== current) return;
    problem.value = error instanceof ApiError && error.status === 404
      ? '当前服务还不支持拼图登录，请先升级服务端。' : messageOf(error);
  } finally {
    if (current === request) fetching.value = false;
  }
}

function reset() {
  request++;
  password.value = confirm.value = code.value = problem.value = '';
  puzzle.value = undefined;
  offset.value = 0;
}

function select(next: Mode) {
  if (mode.value === next) return;
  reset();
  mode.value = next;
  void reload();
}

function open() {
  mode.value = 'password';
  username.value = '';
  dialog.value?.showModal();
  void reload();
}

async function submit() {
  if (!ready.value || !puzzle.value) return;
  if (mode.value === 'bind' && password.value !== confirm.value) {
    problem.value = '两次输入的密码不一致';
    return;
  }
  const account = { username: username.value.trim(), password: password.value };
  const invite = code.value.trim();
  const fields: LoginFields = mode.value === 'password' ? { mode: 'password', ...account }
    : mode.value === 'bind' ? { mode: 'bind', ...account, code: invite } : { mode: 'invite', code: invite };
  submitting.value = true;
  problem.value = '';
  try {
    await signIn({ ...fields, id: puzzle.value.id, offset: offset.value }, remember.value);
  } catch (error) {
    void reload(messageOf(error));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <button class="primary enter" type="button" @click="open">登录幻映 Live</button>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="登录幻映 Live" @close="reset" @cancel="submitting && $event.preventDefault()">
      <button class="close" type="button" aria-label="关闭" :disabled="submitting" @click="dialog?.close()">×</button>
      <header><img src="../assets/avtryon.svg" alt="" width="38" height="38" />幻映 Live</header>
      <form autocomplete="off" @submit.prevent="submit">
        <nav aria-label="登录方式">
          <button v-for="item in modes" :key="item.id" type="button" :aria-pressed="mode === item.id"
            :disabled="submitting" @click="select(item.id)">{{ item.label }}</button>
        </nav>
        <template v-if="mode !== 'password'">
          <small v-if="mode === 'bind'">绑定后请用账号登录，原邀请码失效，时长和素材保留。</small>
          <small v-else>仅限未绑定的试用账号。已绑定请用账号密码登录。</small>
          <input v-model="code" type="password" aria-label="邀请码" placeholder="原邀请码" autocomplete="off" maxlength="64" required />
        </template>
        <template v-if="mode !== 'invite'">
          <input v-model.trim="username" type="text" aria-label="账号" autofocus spellcheck="false" :placeholder="mode === 'bind' ? '账号 · 4–32 位字母、数字或下划线' : '账号'"
            minlength="4" maxlength="32" pattern="[A-Za-z0-9_]{4,32}" title="4–32 位字母、数字或下划线" required />
          <input v-model="password" type="password" aria-label="密码" :placeholder="mode === 'bind' ? '设置密码 · 至少 12 位' : '密码'"
            autocomplete="off" minlength="12" maxlength="128" required />
          <input v-if="mode === 'bind'" v-model="confirm" type="password" aria-label="确认密码" placeholder="再次输入密码" autocomplete="off" maxlength="128" required />
        </template>
        <div class="verification">
          <div class="hint"><span>拖动滑块，将拼图对准缺口</span>
            <button type="button" :disabled="fetching || submitting" @click="reload()">换一张</button>
          </div>
          <div class="scene">
            <template v-if="puzzle">
              <img :src="puzzle.image" alt="拼图背景" draggable="false" />
              <img :src="puzzle.piece" alt="拼图块" draggable="false" class="piece" :style="{ left: `${offset / 320 * 100}%` }" />
            </template>
            <small v-else>{{ fetching ? '正在加载拼图…' : '拼图未加载' }}</small>
          </div>
          <input v-model.number="offset" type="range" min="0" max="272" step="1" aria-label="拼图位置" :disabled="!puzzle || submitting" />
        </div>
        <small v-if="mode === 'password'">忘记密码请联系管理员核验身份，邀请码不能代替密码。</small>
        <label><input v-model="remember" type="checkbox" />下次自动登录</label>
        <small v-if="problem" role="alert">{{ problem }}</small>
        <button class="submit" type="submit" :disabled="!ready">{{ submitting ? '验证中…' : mode === 'bind' ? '绑定并登录' : '登录' }}</button>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.enter { width: 100%; box-shadow: var(--glass-rim); }
dialog {
  color: var(--text-primary); width: min(382px, 94vw); max-height: 96vh; padding: 25px 30px 28px; border-radius: 26px;
  background: radial-gradient(ellipse at 25% -20%, #a385ff39, transparent 52%), linear-gradient(145deg, #282831fa, #15151bf7);
  border: 1px solid #ffffff26; box-shadow: inset 0 1px #ffffff21, 0 22px 70px #0009;
}
dialog::backdrop { background: #070710a1; backdrop-filter: blur(7px); }
header { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 19px; font-size: 21px; font-weight: 650; }
button { background: none; border: none; color: inherit; font: inherit; padding: 0; cursor: pointer; transition: scale var(--spring), background var(--transition-fast); }
button:disabled { cursor: default; opacity: .55; }
button:enabled:active { scale: .966; }
.close { position: absolute; right: 16px; top: 16px; width: 26px; height: 26px; border-radius: 50%; color: #d0cfdb; background: #ffffff0d; font-size: 18px; line-height: 1; }
.close:hover { background: #ffffff23; }
form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
nav { display: flex; padding: 3px; border-radius: 12px; background: #09091270; margin-bottom: 5px; box-shadow: inset 0 1px 2px #0004; }
nav button { flex: 1; color: #c5c3d1; padding: 7px 0; border-radius: 10px; }
nav button:hover { color: white; }
nav [aria-pressed=true] { background: var(--glass-face), #464553; box-shadow: var(--glass-rim); color: white; }
form > input { width: 100%; padding: 11px 13px; border-radius: 11px; border: 1px solid #ffffff20; background: #07070e5c; color: white; font-size: 14px; }
form > input:focus { outline: none; border-color: #bcabff; box-shadow: 0 0 0 3px #a488ff24; }
form > input::placeholder { color: #aba8bc; }
small, .hint { color: #c9c8d6; font-size: 12px; }
.hint { display: flex; align-items: center; justify-content: space-between; margin: 3px 1px 7px; }
.hint button { color: #cbbbff; padding: 2px 0 2px 8px; }
.hint button:hover { color: white; }
.scene { position: relative; overflow: hidden; aspect-ratio: 320/108; border-radius: 12px; background: #141420; display: grid; place-items: center; }
.scene img { width: 100%; display: block; user-select: none; }
.scene .piece { position: absolute; width: 15%; top: 0; filter: drop-shadow(0 2px 3px #0b043b9e); }
input[type=range] {
  display: block; appearance: none; width: 100%; margin: 7px 0 0; padding: 3px; height: 36px;
  cursor: grab; border-radius: 18px; background: #09091280; box-shadow: inset 0 1px 3px #0005, inset 0 0 0 1px #ffffff17;
}
input[type=range]::-webkit-slider-thumb {
  appearance: none; width: 42px; height: 30px; border-radius: 16px; box-shadow: 0 2px 5px #0006, inset 0 1px white;
  background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 42 30'%3E%3Cpath d='m15 10 5 5-5 5m7-10 5 5-5 5' fill='none' stroke='%23433771' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center no-repeat, linear-gradient(160deg, white, #c7bafa);
}
input[type=range]:active { cursor: grabbing; }
label { display: flex; align-items: center; gap: 7px; color: #d8d7e2; font-size: 12px; cursor: pointer; }
label input { margin: 3px 0; }
[role=alert] { color: var(--danger-text); }
.submit { padding: 11px; border-radius: 22px; background: linear-gradient(#fff, #dbd6fa); box-shadow: var(--glass-rim); color: #1b172b; font-size: 14px; font-weight: 600; }
.submit:enabled:hover { box-shadow: inset 0 1px white, 0 3px 18px #ae8bff4d; }
@media (max-height: 710px) {
  dialog { padding-block: 13px; }
  header { font-size: 17px; margin-bottom: 9px; }
  header img { width: 28px; height: 28px; }
  form { gap: 6px; }
  form > input, .submit { padding-block: 7px; }
  nav { margin-bottom: 2px; }
  .hint { margin-block: 0 3px; }
}
@media (prefers-reduced-motion: no-preference) {
  dialog[open] { animation: appear 220ms cubic-bezier(.2,.8,.25,1); }
  @keyframes appear { from { opacity: 0; transform: scale(.96) translateY(6px); } }
}
</style>
