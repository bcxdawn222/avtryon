<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, formatDuration, messageOf, type Usage, type UsageSession } from './tryon/api';
import { me, signOut } from './tryon/library';

const usage = ref<Usage | null>(null);
const loading = ref(false);
const problem = ref('');

const accountName = computed(() => me.value?.name ?? '已登录');
const balanceText = computed(() => formatDuration(usage.value?.balanceMs ?? me.value?.balanceMs ?? 0));
const sessions = computed(() => usage.value?.sessions ?? []);

const formatTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const stateLabel = (state: UsageSession['state']) => (state === 'open' ? '进行中' : '已结束');

async function load(): Promise<void> {
  if (!api.signedIn.value || loading.value) return;
  loading.value = true;
  problem.value = '';
  try {
    const [account, data] = await Promise.all([api.me(), api.usage()]);
    me.value = { name: account.name, balanceMs: data.balanceMs };
    usage.value = data;
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function exit(): void {
  signOut();
  usage.value = null;
  problem.value = '';
}

onMounted(load);
</script>

<template>
  <section class="account-panel">
    <h2>会员中心</h2>

    <p v-if="!api.signedIn.value" class="note">先在画面页左上角用邀请码登录。</p>

    <template v-else>
      <div class="card summary">
        <div class="info">
          <div class="field">
            <span class="label">当前账号</span>
            <strong class="value">{{ accountName }}</strong>
          </div>
          <div class="field">
            <span class="label">剩余时长</span>
            <strong class="value accent">{{ balanceText }}</strong>
          </div>
        </div>
        <div class="actions">
          <button type="button" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新记录' }}</button>
          <button class="danger" type="button" @click="exit">退出登录</button>
        </div>
      </div>

      <div class="card recharge">
        <h3>充值</h3>
        <p class="note">联系销售充值，按小时计费。</p>
      </div>

      <div class="card history">
        <h3>最近使用记录</h3>
        <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
        <p v-else-if="loading && !usage" class="note">正在加载…</p>
        <p v-else-if="sessions.length === 0" class="note">还没有使用记录。</p>
        <table v-else>
          <thead>
            <tr>
              <th>开始时间</th>
              <th>用了多久</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(s, index) in sessions" :key="`${s.startedAt}-${index}`">
              <td>{{ formatTime(s.startedAt) }}</td>
              <td>{{ formatDuration(s.chargedMs) }}</td>
              <td>
                <span class="status" :class="s.state">{{ stateLabel(s.state) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.account-panel { max-width: 820px; display: flex; flex-direction: column; gap: 16px; }
.account-panel h2 { margin: 0; font-size: 20px; }
.account-panel h3 { margin: 0 0 8px; font-size: 16px; }
.card { padding: 16px 20px; border: 1px solid #3c4043; border-radius: 10px; background: #16181d; }
.summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; }
.info { display: flex; flex-wrap: wrap; gap: 32px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.label { color: #9aa0a6; font-size: 13px; }
.value { font-size: 18px; font-weight: 600; }
.value.accent { color: #8ab4f8; }
.actions { display: flex; gap: 8px; }
button { padding: 6px 14px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
button.danger { border-color: #f28b82; background: none; color: #f28b82; }
.note { margin: 0; color: #9aa0a6; font-size: 14px; }
.problem { margin: 0; color: #f28b82; font-size: 14px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 8px 10px; border-bottom: 1px solid #2b2e36; text-align: left; }
th { color: #9aa0a6; font-weight: 500; }
tbody tr:last-child td { border-bottom: 0; }
.status { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; }
.status.open { background: rgb(138 180 248 / 0.16); color: #8ab4f8; }
.status.closed { background: rgb(154 160 166 / 0.16); color: #9aa0a6; }
</style>
