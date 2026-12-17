<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { Overview } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import PointsChart from '../components/PointsChart.vue';
import { auditActionLabel, formatAuditDetail, formatDuration, formatHours, formatNumber, formatTime } from '../format';

const data = ref<Overview | null>(null);
const loading = ref(true);
const errorText = ref('');

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    data.value = await call('GET /overview');
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>概览</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div v-else-if="loading && !data" class="card state-box">正在加载概览数据…</div>

    <template v-else-if="data">
      <div class="kpi-grid">
        <div class="card kpi">
          <span class="kpi-label">Xmax 积分余额</span>
          <strong class="kpi-value num">{{ data.pointsBalance === null ? '获取失败' : formatNumber(data.pointsBalance) }}</strong>
          <span class="kpi-sub muted">
            近 24 小时消耗：<span class="num">{{ data.pointsPerHour === null ? '—' : `${formatNumber(data.pointsPerHour, 1)} / 小时` }}</span>
          </span>
        </div>

        <div class="card kpi">
          <span class="kpi-label">预计还能用</span>
          <strong class="kpi-value num" :class="{ warn: data.hoursLeft !== null && data.hoursLeft < 24 }">
            {{ data.hoursLeft === null ? '数据不足' : formatHours(data.hoursLeft) }}
          </strong>
          <span class="kpi-sub muted">按最近 24 小时平均消耗估算</span>
        </div>

        <div class="card kpi">
          <span class="kpi-label">正在进行的会话</span>
          <strong class="kpi-value num">
            <span class="dot" :class="{ ok: data.liveSessions > 0 }" aria-hidden="true" />
            {{ data.liveSessions }}
          </strong>
          <span class="kpi-sub muted">
            账号总数 <span class="num">{{ data.accounts.total }}</span> · 停用 <span class="num">{{ data.accounts.disabled }}</span>
          </span>
        </div>

        <div class="card kpi">
          <span class="kpi-label">今日 / 近 7 天用量</span>
          <strong class="kpi-value num">{{ formatDuration(data.usedTodayMs) }}</strong>
          <span class="kpi-sub muted">近 7 天：<span class="num">{{ formatDuration(data.used7dMs) }}</span></span>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">Xmax 积分走势（近 7 天）</h2>
        <PointsChart :points="data.pointsHistory" />
      </div>

      <div class="card">
        <h2 class="card-title">最近 10 条操作</h2>
        <div v-if="data.recentAudit.length === 0" class="state-box">还没有操作记录。</div>
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>管理员</th>
                <th>操作</th>
                <th>对象</th>
                <th>详情</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="entry in data.recentAudit" :key="entry.id">
                <td class="num">{{ formatTime(entry.at) }}</td>
                <td>{{ entry.admin ?? '—' }}</td>
                <td>{{ auditActionLabel(entry.action) }}</td>
                <td>{{ entry.target }}</td>
                <td class="muted truncate" :title="formatAuditDetail(entry.detail)">{{ formatAuditDetail(entry.detail) }}</td>
                <td class="num muted">{{ entry.ip }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3);
}

.kpi {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.kpi-label {
  color: var(--text-secondary);
  font-size: 12px;
}

.kpi-value {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 20px;
  font-weight: 600;
  line-height: 1.25;
}

.kpi-value.warn {
  color: var(--warning);
}

.kpi-sub {
  font-size: 12px;
}
</style>
