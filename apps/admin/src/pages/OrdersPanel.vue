<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AdminOrderRow, OrderStatus } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import { ORDER_STATUS_LABELS, formatDuration, formatPrice, formatTime } from '../format';

const orders = ref<AdminOrderRow[]>([]);
const loading = ref(true);
const errorText = ref('');
const statusFilter = ref<'' | OrderStatus>('');
const confirmTarget = ref<AdminOrderRow | null>(null);
const confirmNote = ref('');
const confirmError = ref('');
const confirming = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    orders.value = [...(await call('GET /orders', { status: statusFilter.value || undefined, limit: 200 }))];
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openConfirm(order: AdminOrderRow): void {
  confirmTarget.value = order;
  confirmNote.value = '';
  confirmError.value = '';
}

async function submitConfirm(): Promise<void> {
  if (!confirmTarget.value) return;
  confirmError.value = '';
  const note = confirmNote.value.trim();
  if ([...note].length > 200) {
    confirmError.value = '备注不能超过 200 个字';
    return;
  }
  confirming.value = true;
  try {
    const updated = await call('POST /orders/:orderNo/confirm', { orderNo: confirmTarget.value.orderNo }, note ? { note } : {});
    orders.value = orders.value.map((o) => (o.orderNo === updated.orderNo ? updated : o));
    confirmTarget.value = null;
  } catch (error) {
    confirmError.value = messageOf(error);
  } finally {
    confirming.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="stack">
    <p class="muted page-hint">未接微信支付：用户下单后显示「订单待管理员确认」，管理员核对收款并确认后，时长才到账。</p>
    <div class="toolbar">
      <select v-model="statusFilter" class="select" aria-label="按订单状态筛选" @change="load">
        <option value="">全部订单</option>
        <option value="pending">待管理员确认</option>
        <option value="paid">已确认收款</option>
        <option value="cancelled">已取消</option>
      </select>
      <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
    </div>
    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div class="card">
      <div v-if="loading && orders.length === 0" class="state-box">正在加载订单…</div>
      <div v-else-if="orders.length === 0" class="state-box">没有符合条件的订单。</div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>订单号</th>
              <th>账号</th>
              <th>套餐</th>
              <th>金额</th>
              <th>到账时长</th>
              <th>状态</th>
              <th>下单时间</th>
              <th>确认信息</th>
              <th>备注</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="order in orders" :key="order.id">
              <td class="mono">{{ order.orderNo }}</td>
              <td>{{ order.accountName }}</td>
              <td>{{ order.planName }}</td>
              <td class="num">{{ formatPrice(order.amountCents) }}</td>
              <td class="num">{{ formatDuration(order.creditsMs) }}</td>
              <td>
                <span class="badge" :class="order.status === 'paid' ? 'ok' : order.status === 'pending' ? 'warn' : 'err'">
                  {{ ORDER_STATUS_LABELS[order.status] }}
                </span>
              </td>
              <td class="num muted">{{ formatTime(order.createdAt) }}</td>
              <td class="muted">
                <template v-if="order.paidAt">{{ formatTime(order.paidAt) }} · {{ order.paidBy || '—' }}</template>
                <template v-else>—</template>
              </td>
              <td class="muted truncate" :title="order.note">{{ order.note || '—' }}</td>
              <td>
                <div class="row-actions">
                  <button v-if="order.status === 'pending'" type="button" class="btn btn-sm btn-primary" @click="openConfirm(order)">确认收款</button>
                  <span v-else class="subtle">—</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="confirmTarget" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="确认订单收款" @click.self="confirmTarget = null">
      <div class="dialog">
        <h2>确认订单收款</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitConfirm">
          <p class="muted confirm-line">
            订单 <span class="mono">{{ confirmTarget.orderNo }}</span> · {{ confirmTarget.accountName }} · {{ confirmTarget.planName }}
          </p>
          <p class="muted confirm-line">
            金额 <strong class="num">{{ formatPrice(confirmTarget.amountCents) }}</strong>，确认后给账号增加
            <strong class="num">{{ formatDuration(confirmTarget.creditsMs) }}</strong>。
          </p>
          <p class="muted confirm-line">请先线下核对微信收款，再点击确认；确认后订单变为已确认收款，重复确认不会重复加时长。</p>
          <div class="field">
            <label for="order-note">备注（可选，最多 200 字）</label>
            <input id="order-note" v-model="confirmNote" class="input" maxlength="200" placeholder="例如：微信收款已核对" />
          </div>
          <div v-if="confirmError" class="alert" role="alert">{{ confirmError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="confirming" @click="confirmTarget = null">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="confirming">{{ confirming ? '确认中…' : '确认收款' }}</button>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page-hint {
  margin: -6px 0 0;
  font-size: 12.5px;
}

.confirm-line {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
