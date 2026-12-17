<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AuditAction, AuditEntry } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import { AUDIT_ACTION_LABELS, auditActionLabel, formatAuditDetail, formatTime } from '../format';

const entries = ref<readonly AuditEntry[]>([]);
const loading = ref(true);
const errorText = ref('');
const actionFilter = ref<'' | AuditAction>('');
const limit = ref(200);

const ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS) as [AuditAction, string][];

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    entries.value = await call('GET /audit', {
      action: actionFilter.value || undefined,
      limit: limit.value,
    });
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
      <h1>日志</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
    </div>

    <div class="toolbar">
      <select v-model="actionFilter" class="select" aria-label="按操作类型筛选" @change="load">
        <option value="">全部操作类型</option>
        <option v-for="[code, label] in ACTION_OPTIONS" :key="code" :value="code">{{ label }}</option>
      </select>

      <select v-model.number="limit" class="select num" aria-label="显示条数" @change="load">
        <option :value="100">最近 100 条</option>
        <option :value="200">最近 200 条</option>
        <option :value="500">最近 500 条</option>
      </select>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>

    <div class="card">
      <div v-if="loading && entries.length === 0" class="state-box">正在加载审计日志…</div>
      <div v-else-if="entries.length === 0" class="state-box">没有符合条件的审计记录。</div>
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
            <tr v-for="entry in entries" :key="entry.id">
              <td class="num">{{ formatTime(entry.at) }}</td>
              <td>{{ entry.admin ?? '—' }}</td>
              <td>
                <span class="badge" :class="entry.action === 'admin.login_failed' ? 'err' : ''">
                  {{ auditActionLabel(entry.action) }}
                </span>
              </td>
              <td>{{ entry.target }}</td>
              <td class="muted truncate" :title="formatAuditDetail(entry.detail)">{{ formatAuditDetail(entry.detail) }}</td>
              <td class="num muted">{{ entry.ip }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>
