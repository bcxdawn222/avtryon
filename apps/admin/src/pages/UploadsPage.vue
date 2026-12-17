<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AccountRow, UploadRow } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { formatTime } from '../format';

const accounts = ref<readonly AccountRow[]>([]);
const uploads = ref<UploadRow[]>([]);
const loading = ref(true);
const errorText = ref('');

const accountFilter = ref('');
const kindFilter = ref<'' | 'garment' | 'character'>('');
const showRemoved = ref(false);

const deleteTarget = ref<UploadRow | null>(null);
const deleting = ref(false);

async function loadAccounts(): Promise<void> {
  try {
    accounts.value = await call('GET /accounts');
  } catch {
    // Accounts filter stays empty if unavailable; uploads error surfaces below.
  }
}

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    uploads.value = [
      ...(await call('GET /uploads', {
        accountId: accountFilter.value || undefined,
        kind: kindFilter.value || undefined,
        removed: showRemoved.value ? 1 : 0,
      })),
    ];
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

async function confirmDelete(): Promise<void> {
  if (!deleteTarget.value) return;
  deleting.value = true;
  errorText.value = '';
  try {
    await call('DELETE /uploads/:kind/:id', {
      kind: deleteTarget.value.kind,
      id: deleteTarget.value.id,
    });
    deleteTarget.value = null;
    await load();
  } catch (error) {
    errorText.value = messageOf(error);
    deleteTarget.value = null;
  } finally {
    deleting.value = false;
  }
}

onMounted(() => {
  void loadAccounts();
  void load();
});
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>用户上传</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      </div>
    </div>

    <div class="toolbar">
      <select v-model="accountFilter" class="select" aria-label="按账号筛选" @change="load">
        <option value="">全部账号</option>
        <option v-for="acc in accounts" :key="acc.id" :value="String(acc.id)">{{ acc.name }}</option>
      </select>

      <select v-model="kindFilter" class="select" aria-label="按类型筛选" @change="load">
        <option value="">全部类型</option>
        <option value="garment">衣服图</option>
        <option value="character">人物图</option>
      </select>

      <label class="check-label">
        <input v-model="showRemoved" type="checkbox" @change="load" />
        <span>只看已删除</span>
      </label>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div v-if="loading && uploads.length === 0" class="card state-box">正在加载用户上传…</div>
    <div v-else-if="uploads.length === 0" class="card state-box">当前筛选条件下没有上传记录。</div>

    <div v-else class="upload-grid">
      <article v-for="u in uploads" :key="`${u.kind}-${u.id}`" class="card upload-card">
        <div class="thumb-wrap">
          <img :src="u.url" :alt="u.name" class="thumb" />
          <span class="badge kind-pill">{{ u.kind === 'garment' ? '衣服' : '人物' }}</span>
        </div>
        <div class="upload-info">
          <div class="upload-name" :title="u.name">{{ u.name }}</div>
          <div class="muted upload-meta">{{ u.accountName }}</div>
          <div class="subtle num upload-time">{{ formatTime(u.createdAt) }}</div>
        </div>
        <div class="upload-foot">
          <span v-if="u.removed" class="badge err">已删除</span>
          <button v-else type="button" class="btn btn-sm btn-danger" @click="deleteTarget = u">删除</button>
        </div>
      </article>
    </div>

    <ConfirmDialog
      :open="deleteTarget !== null"
      title="确认删除用户上传"
      :message="
        deleteTarget
          ? `确定删除「${deleteTarget.accountName}」上传的${deleteTarget.kind === 'garment' ? '衣服图' : '人物图'}「${deleteTarget.name}」吗？`
          : ''
      "
      confirm-label="确认删除"
      :busy="deleting"
      @confirm="confirmDelete"
      @cancel="deleteTarget = null"
    />
  </section>
</template>

<style scoped>
.check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  cursor: pointer;
}

.upload-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: var(--space-3);
}

.upload-card {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.thumb-wrap {
  position: relative;
  height: 176px;
  background: var(--bg-surface);
}

.thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.kind-pill {
  position: absolute;
  top: 8px;
  left: 8px;
  background: rgba(24, 24, 24, 0.82);
  color: var(--text-primary);
}

.upload-info {
  padding: 10px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.upload-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.upload-meta {
  font-size: 12px;
}

.upload-time {
  font-size: 11.5px;
}

.upload-foot {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border-subtle);
}
</style>
