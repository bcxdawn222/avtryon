<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { SessionList, SessionRow } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { formatDuration, formatTime, sessionStateLabel } from '../format';

const data = ref<SessionList | null>(null);
const loading = ref(true);
const errorText = ref('');
const revokeTarget = ref<SessionRow | null>(null);
const revoking = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    data.value = await call('GET /sessions');
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

async function confirmRevoke(): Promise<void> {
  if (!revokeTarget.value) return;
  revoking.value = true;
  errorText.value = '';
  try {
    await call('POST /sessions/:ticketId/revoke', { ticketId: revokeTarget.value.ticketId });
    revokeTarget.value = null;
    await load();
  } catch (error) {
    errorText.value = messageOf(error);
    revokeTarget.value = null;
  } finally {
    revoking.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>会话</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div v-else-if="loading && !data" class="card state-box">正在加载会话列表…</div>

    <template v-else-if="data">
      <div class="card">
        <h2 class="card-title">正在进行（<span class="num">{{ data.live.length }}</span>）</h2>
        <div v-if="data.live.length === 0" class="state-box">当前没有正在进行的会话。</div>
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>账号</th>
                <th>会话实例</th>
                <th>开始时间</th>
                <th>已用时长</th>
                <th>最近心跳</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in data.live" :key="s.ticketId">
                <td>{{ s.accountName }}</td>
                <td class="num muted">{{ s.ticketId }}</td>
                <td class="num">{{ formatTime(s.startedAt) }}</td>
                <td class="num">{{ formatDuration(s.chargedMs) }}</td>
                <td class="num muted">{{ formatTime(s.lastBeatAt) }}</td>
                <td>
                  <span class="badge" :class="s.revoked ? 'warn' : 'ok'">
                    <span class="dot" :class="s.revoked ? 'warn' : 'ok'" />
                    {{ sessionStateLabel(s) }}
                  </span>
                </td>
                <td>
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    :disabled="s.revoked"
                    @click="revokeTarget = s"
                  >
                    {{ s.revoked ? '已下发停止' : '强制停止' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">最近历史（最多 200 条）</h2>
        <div v-if="data.recent.length === 0" class="state-box">还没有历史会话记录。</div>
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>账号</th>
                <th>会话实例</th>
                <th>开始时间</th>
                <th>结束时间</th>
                <th>已用时长</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in data.recent" :key="s.ticketId">
                <td>{{ s.accountName }}</td>
                <td class="num muted">{{ s.ticketId }}</td>
                <td class="num">{{ formatTime(s.startedAt) }}</td>
                <td class="num muted">{{ formatTime(s.closedAt) }}</td>
                <td class="num">{{ formatDuration(s.chargedMs) }}</td>
                <td>
                  <span class="badge" :class="s.revoked ? 'err' : ''">{{ sessionStateLabel(s) }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <ConfirmDialog
      :open="revokeTarget !== null"
      title="确认强制停止会话"
      :message="
        revokeTarget
          ? `确定强制停止「${revokeTarget.accountName}」的会话（${revokeTarget.ticketId}）吗？客户端下一次心跳将收到 403，10 秒内中断上游推流。`
          : ''
      "
      confirm-label="确认强制停止"
      :busy="revoking"
      @confirm="confirmRevoke"
      @cancel="revokeTarget = null"
    />
  </section>
</template>
