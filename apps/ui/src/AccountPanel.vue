<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, formatDuration, messageOf, type LedgerPage, type Order, type OrderPage, type Plan, type Usage, type UsageSession } from './tryon/api';
import LoginDialog from './tryon/LoginDialog.vue';
import { me, problem as sessionProblem, signOut } from './tryon/library';

const usage = ref<Usage | null>(null);
const ledger = ref<LedgerPage | null>(null);
const plans = ref<Plan[]>([]);
const orders = ref<OrderPage | null>(null);
const loading = ref(false);
const problem = ref('');
const code = ref('');
const redeemBusy = ref(false);
const notice = ref('');
const buyingId = ref<number | null>(null);
const orderBusy = ref('');

const accountName = computed(() => me.value?.name ?? '已登录');
function exactTime(ms: number): string {
  const seconds = (ms % 60_000) / 1000;
  if (ms < 60_000) return `${seconds} 秒`;
  return seconds ? `${formatDuration(ms)} ${seconds} 秒` : formatDuration(ms);
}
const balanceText = computed(() => {
  const ms = usage.value?.balanceMs ?? me.value?.balanceMs ?? 0;
  return exactTime(ms);
});
const sessions = computed(() => usage.value?.sessions ?? []);
const ledgerItems = computed(() => ledger.value?.items ?? []);
const ordersList = computed(() => orders.value?.items ?? []);
const KIND: Record<string, string> = { recharge: '充值到账', redeem: '卡密兑换', adjust: '管理员调整', consume: '使用扣费', refund: '退款返还' };
const ORDER: Record<Order['status'], string> = { pending: '待确认', paid: '已到账', cancelled: '已取消' };

const formatTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const stateLabel = (state: UsageSession['state']) => (state === 'open' ? '进行中' : '已结束');
const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`;
const deltaText = (ms: number) => `${ms > 0 ? '+' : ms < 0 ? '-' : ''}${exactTime(Math.abs(ms))}`;

async function load(): Promise<void> {
  if (!api.signedIn.value || loading.value) return;
  loading.value = true;
  problem.value = '';
  try {
    const [account, data, entries, availablePlans, orderPage] = await Promise.all([
      api.me(), api.usage(), api.ledger(), api.plans(), api.orders(),
    ]);
    me.value = { name: account.name, balanceMs: data.balanceMs };
    usage.value = data;
    ledger.value = entries;
    plans.value = availablePlans;
    orders.value = orderPage;
  } catch (error) {
    problem.value = messageOf(error);
    if (ledger.value === null) {
      // An older server without wallet endpoints still shows usage.
      try {
        const [account, data] = await Promise.all([api.me(), api.usage()]);
        me.value = { name: account.name, balanceMs: data.balanceMs };
        usage.value = data;
      } catch { /* keep the first problem */ }
    }
  } finally {
    loading.value = false;
  }
}

async function redeem(): Promise<void> {
  const value = code.value.trim();
  if (!value || redeemBusy.value) return;
  redeemBusy.value = true;
  notice.value = '';
  problem.value = '';
  try {
    const result = await api.redeem(value);
    notice.value = `兑换成功，到账 ${formatDuration(result.creditedMs)}，当前剩余 ${formatDuration(result.balanceMs)}`;
    code.value = '';
    await load();
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    redeemBusy.value = false;
  }
}

async function buy(plan: Plan): Promise<void> {
  if (buyingId.value !== null) return;
  buyingId.value = plan.id;
  notice.value = '';
  problem.value = '';
  try {
    const order = await api.createOrder(plan.id);
    notice.value = `订单 ${order.orderNo} 已创建（${money(order.amountCents)}，${formatDuration(order.creditsMs)}），联系管理员确认收款后自动到账`;
    const page = await api.orders();
    orders.value = page;
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    buyingId.value = null;
  }
}

async function cancel(order: Order): Promise<void> {
  if (orderBusy.value) return;
  orderBusy.value = order.orderNo;
  problem.value = '';
  try {
    await api.cancelOrder(order.orderNo);
    orders.value = await api.orders();
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    orderBusy.value = '';
  }
}

function clearAccount(): void {
  code.value = '';
  usage.value = null;
  ledger.value = null;
  orders.value = null;
  plans.value = [];
  problem.value = '';
  notice.value = '';
}

watch(api.signedIn, (signedIn) => {
  if (signedIn) void load();
  else clearAccount();
}, { immediate: true });
</script>

<template>
  <section class="account-panel">
    <h2>会员中心</h2>

    <LoginDialog v-if="!api.signedIn.value" />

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
          <button type="button" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
          <button class="danger" type="button" @click="signOut">退出登录</button>
        </div>
      </div>

      <p v-if="problem || sessionProblem" class="problem" role="alert">{{ problem || sessionProblem }}</p>
      <p v-if="notice" class="notice" role="status">{{ notice }}</p>

      <div class="card recharge">
        <h3>卡密兑换</h3>
        <form class="redeem" @submit.prevent="redeem">
          <input v-model="code" type="text" placeholder="输入兑换码 / 卡密" autocomplete="off" aria-label="兑换码" />
          <button type="submit" :disabled="!code.trim() || redeemBusy">{{ redeemBusy ? '兑换中…' : '立即兑换' }}</button>
        </form>
      </div>

      <div v-if="plans.length" class="card plans-card">
        <h3>时长套餐</h3>
        <div class="plans">
          <div v-for="p in plans" :key="p.id" class="plan">
            <strong>{{ p.name }}</strong>
            <span class="price">{{ money(p.priceCents) }}</span>
            <span class="credits">{{ formatDuration(p.creditsMs) }}<template v-if="p.bonusMs > 0">（含赠送 {{ formatDuration(p.bonusMs) }}）</template></span>
            <button type="button" :disabled="buyingId !== null" @click="buy(p)">{{ buyingId === p.id ? '下单中…' : '下单' }}</button>
          </div>
        </div>
        <p class="hint">下单后由管理员确认收款，确认后时长自动到账。</p>
      </div>

      <div v-if="ordersList.length" class="card">
        <h3>我的订单</h3>
        <table>
          <thead><tr><th>订单号</th><th>套餐</th><th>金额</th><th>状态</th><th>时间</th><th /></tr></thead>
          <tbody>
            <tr v-for="o in ordersList" :key="o.orderNo">
              <td class="mono">{{ o.orderNo }}</td>
              <td>{{ o.planName }}</td>
              <td>{{ money(o.amountCents) }}</td>
              <td><span class="status" :class="o.status">{{ ORDER[o.status] }}</span></td>
              <td>{{ formatTime(o.createdAt) }}</td>
              <td><button v-if="o.status === 'pending'" class="small" type="button" :disabled="orderBusy === o.orderNo" @click="cancel(o)">取消</button></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="ledgerItems.length" class="card">
        <h3>时长流水</h3>
        <table>
          <thead><tr><th>时间</th><th>类型</th><th>变动</th><th>变动后</th><th>备注</th></tr></thead>
          <tbody>
            <tr v-for="e in ledgerItems" :key="e.id">
              <td>{{ formatTime(e.createdAt) }}</td>
              <td>{{ KIND[e.kind] ?? e.kind }}</td>
              <td :class="{ plus: e.deltaMs > 0, minus: e.deltaMs < 0 }">{{ deltaText(e.deltaMs) }}</td>
              <td>{{ exactTime(e.balanceAfterMs) }}</td>
              <td>{{ e.note || e.ref }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card history">
        <h3>最近使用记录</h3>
        <p v-if="usage?.stopPending" class="note" role="status">上一场关停待确认，暂不能开始新试穿。</p>
        <p v-if="loading && !usage" class="note">正在加载…</p>
        <p v-else-if="sessions.length === 0" class="note">还没有使用记录。</p>
        <table v-else>
          <thead><tr><th>开始时间</th><th>用了多久</th><th>状态</th></tr></thead>
          <tbody>
            <tr v-for="(s, index) in sessions" :key="`${s.startedAt}-${index}`">
              <td>{{ formatTime(s.startedAt) }}</td>
              <td>{{ exactTime(s.chargedMs) }}</td>
              <td><span class="status" :class="s.state">{{ stateLabel(s.state) }}</span></td>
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
.card { padding: 16px 20px; border: 1px solid var(--border-default); border-radius: 10px; background: var(--bg-panel); overflow-x: auto; }
.summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; }
.info { display: flex; flex-wrap: wrap; gap: 32px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.label { color: var(--text-secondary); font-size: 13px; }
.value { font-size: 18px; font-weight: 600; }
.value.accent { color: var(--accent); }
.actions { display: flex; gap: 8px; }
button { padding: 6px 14px; border: 1px solid var(--border-default); border-radius: 6px; background: var(--bg-surface); color: var(--text-primary); font: inherit; cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
button.danger { border-color: var(--danger); background: none; color: var(--danger); }
button.small { padding: 2px 8px; font-size: 12px; }
.note { margin: 0; color: var(--text-secondary); font-size: 14px; }
.problem { margin: 0; color: var(--danger); font-size: 14px; }
.notice { margin: 0; color: var(--accent); font-size: 14px; }
.hint { margin: 8px 0 0; color: var(--text-muted); font-size: 12px; }
.redeem { display: flex; gap: 8px; flex-wrap: wrap; }
.redeem input { min-width: 220px; flex: 1; padding: 7px 10px; border: 1px solid var(--border-default); border-radius: 6px; background: var(--bg-app); color: var(--text-primary); font: inherit; }
.plans { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.plan { display: flex; flex-direction: column; gap: 4px; padding: 12px; border: 1px solid var(--border-default); border-radius: 8px; background: var(--bg-surface); }
.plan .price { font-size: 18px; font-weight: 600; color: var(--accent); }
.plan .credits { font-size: 12px; color: var(--text-secondary); }
.plan button { margin-top: 4px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 8px 10px; border-bottom: 1px solid var(--border-subtle); text-align: left; white-space: nowrap; }
th { color: var(--text-secondary); font-weight: 500; }
tbody tr:last-child td { border-bottom: 0; }
.mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.plus { color: var(--accent); }
.minus { color: var(--text-secondary); }
.status { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: var(--border-subtle); color: var(--text-secondary); }
.status.open, .status.paid { background: var(--accent-soft); color: var(--accent); }
.status.pending { background: var(--warn-soft, var(--border-subtle)); color: var(--warn, var(--accent)); }
</style>
