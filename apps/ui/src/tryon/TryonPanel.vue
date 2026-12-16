<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { camera } from '../camera/camera';
import { consent } from '../consent/consent';
import { api, messageOf, type Garment, type Me } from './api';
import { garmentLook } from './look';
import { showOriginalOnDrop, tryon } from './tryon';

const code = ref('');
const me = ref<Me | null>(null);
const garments = ref<Garment[]>([]);
const chosen = ref('');
const problem = ref('');
const status = tryon.status;
const cameraOn = computed(() => camera.status.value.kind === 'on');
const running = computed(() => status.value.kind === 'starting' || status.value.kind === 'on');
const minutesLeft = computed(() => (me.value ? Math.max(0, Math.floor(me.value.balanceMs / 60_000)) : 0));

const line = computed(() => {
  const s = status.value;
  if (s.kind === 'starting') return `正在连接换装服务（${s.look.name}），对方看到的是连接卡。`;
  if (s.kind === 'on' && s.fresh) return `正在换装：${s.look.name}`;
  if (s.kind === 'on') return `换装画面卡住了，对方暂时看到${showOriginalOnDrop.value ? '带标识的原画' : '暂停卡'}。`;
  if (s.kind === 'failed') return s.message;
  return cameraOn.value ? '没在换装，对方看到的是摄像头原画。' : '先打开摄像头，才能换装。';
});

async function refresh(): Promise<void> {
  if (!api.signedIn.value) return;
  try {
    me.value = await api.me();
    garments.value = await api.garments();
    if (!garments.value.some((g) => g.id === chosen.value)) chosen.value = garments.value[0]?.id ?? '';
  } catch (error) {
    problem.value = messageOf(error);
  }
}

async function signIn(): Promise<void> {
  problem.value = '';
  try {
    await api.login(code.value);
    code.value = '';
    await refresh();
  } catch (error) {
    problem.value = messageOf(error);
  }
}

function signOut(): void {
  tryon.stop();
  api.signOut();
  me.value = null;
  garments.value = [];
}

async function start(): Promise<void> {
  const grant = consent.grant();
  const garment = garments.value.find((g) => g.id === chosen.value);
  if (!grant || !garment) return;
  problem.value = '';
  await tryon.start(grant, garmentLook(garment));
  void refresh();
}

async function pick(garment: Garment): Promise<void> {
  chosen.value = garment.id;
  await tryon.change(garmentLook(garment));
}

function stop(): void {
  tryon.stop();
  void refresh();
}

onMounted(refresh);
</script>

<template>
  <section class="tryon">
    <form v-if="!api.signedIn.value" class="row" @submit.prevent="signIn">
      <input v-model="code" aria-label="邀请码" placeholder="输入邀请码登录后才能换装" autocomplete="off" />
      <button class="primary" type="submit" :disabled="code.trim().length < 8">登录</button>
    </form>
    <template v-else>
      <div class="row">
        <span class="who">{{ me ? `${me.name} · 剩余 ${minutesLeft} 分钟` : '已登录' }}</span>
        <button class="link" type="button" @click="signOut">退出登录</button>
      </div>
      <div class="row garments" role="group" aria-roledescription="衣服">
        <button v-for="g in garments" :key="g.id" type="button" :class="{ on: g.id === chosen }" @click="pick(g)">
          <img :src="g.url" alt="" />{{ g.name }}
        </button>
        <span v-if="garments.length === 0" class="muted">还没有可换的衣服</span>
      </div>
      <div class="row">
        <button v-if="!running" class="primary" type="button" :disabled="!cameraOn || !chosen" @click="start">开始换装</button>
        <button v-else type="button" @click="stop">停止换装</button>
        <label class="muted"><input v-model="showOriginalOnDrop" type="checkbox" /> 断线时显示原画（会露出原来的衣服）</label>
      </div>
    </template>
    <p class="line" role="status" aria-live="polite">{{ problem || line }}</p>
  </section>
</template>

<style>
.tryon { margin-bottom: 12px; padding: 10px 14px; border: 1px solid #3c4043; border-radius: 8px; background: #16181d; }
.tryon .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.tryon input:not([type]) { flex: 1; min-width: 220px; padding: 6px 10px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; }
.tryon button { padding: 6px 12px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
.tryon button.primary, .tryon button.on { border-color: #8ab4f8; color: #8ab4f8; }
.tryon button:disabled { opacity: 0.5; cursor: default; }
.tryon button.link { border: 0; background: none; color: #8ab4f8; }
.tryon .garments button { display: flex; align-items: center; gap: 6px; }
.tryon .garments img { width: 28px; height: 36px; object-fit: cover; border-radius: 4px; }
.tryon .muted { color: #9aa0a6; font-size: 13px; }
.tryon .line { margin: 0; color: #9aa0a6; font-size: 13px; }
</style>
