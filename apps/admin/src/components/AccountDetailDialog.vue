<script setup lang="ts">
import { ref, watch } from 'vue';
import type { AccountRow, SessionRow, UploadRow } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import { formatDuration, formatTime, sessionStateLabel } from '../format';

const props = defineProps<{
  account: AccountRow | null;
}>();

const emit = defineEmits<{
  close: [];
  updated: [account: AccountRow];
}>();

const editName = ref('');
const editNote = ref('');
const saving = ref(false);
const saveError = ref('');

const loading = ref(false);
const loadError = ref('');
const sessions = ref<readonly SessionRow[]>([]);
const uploads = ref<readonly UploadRow[]>([]);

async function loadDetails(acc: AccountRow): Promise<void> {
  editName.value = acc.name;
  editNote.value = acc.note;
  saveError.value = '';
  loading.value = true;
  loadError.value = '';
  sessions.value = [];
  uploads.value = [];
  try {
    const [sess, ups] = await Promise.all([
      call('GET /accounts/:id/sessions', { id: acc.id }),
      call('GET /uploads', { accountId: acc.id, removed: 0 }),
    ]);
    sessions.value = sess;
    uploads.value = ups;
  } catch (error) {
    loadError.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.account,
  (acc) => {
    if (acc) void loadDetails(acc);
  },
  { immediate: true },
);

async function saveProfile(): Promise<void> {
  if (!props.account) return;
  saveError.value = '';
  const name = editName.value.trim();
  if (!name || name.length > 30) {
    saveError.value = '账号名需要 1 到 30 个字';
    return;
  }
  if (editNote.value.trim().length > 200) {
    saveError.value = '备注不能超过 200 个字';
    return;
  }
  saving.value = true;
  try {
    const updated = await call('PATCH /accounts/:id', { id: props.account.id }, {
      name,
      note: editNote.value.trim(),
    });
    emit('updated', updated);
  } catch (error) {
    saveError.value = messageOf(error);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div v-if="account" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="账号详情" @click.self="emit('close')">
    <div class="dialog wide">
      <div class="detail-head">
        <h2>{{ account.name }}</h2>
        <button type="button" class="btn btn-sm" @click="emit('close')">关闭</button>
      </div>

      <div class="dialog-body">
        <div class="summary-strip">
          <span>剩余时长：<strong class="num">{{ formatDuration(account.balanceMs) }}</strong></span>
          <span>创建时间：<span class="num">{{ formatTime(account.createdAt) }}</span></span>
          <span>最近使用：<span class="num">{{ formatTime(account.lastUsedAt) }}</span></span>
          <span class="badge" :class="account.disabled ? 'err' : account.live ? 'ok' : ''">
            {{ account.disabled ? '已停用' : account.live ? '在线使用中' : '正常' }}
          </span>
        </div>

        <form class="edit-row" @submit.prevent="saveProfile">
          <div class="field">
            <label for="detail-name">名字</label>
            <input id="detail-name" v-model="editName" class="input" maxlength="30" />
          </div>
          <div class="field grow">
            <label for="detail-note">备注</label>
            <input id="detail-note" v-model="editNote" class="input" maxlength="200" placeholder="可选备注" />
          </div>
          <button type="submit" class="btn btn-primary save-btn" :disabled="saving">{{ saving ? '保存中…' : '保存信息' }}</button>
        </form>
        <div v-if="saveError" class="alert" role="alert">{{ saveError }}</div>

        <div v-if="loadError" class="alert" role="alert">{{ loadError }}</div>
        <div v-else-if="loading" class="state-box">正在加载该账号的会话和上传…</div>

        <template v-else>
          <div>
            <h3 class="sub-title">最近会话（{{ sessions.length }}）</h3>
            <div v-if="sessions.length === 0" class="state-box compact">暂无会话记录。</div>
            <div v-else class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>会话编号</th>
                    <th>开始时间</th>
                    <th>结束时间</th>
                    <th>已用时长</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="s in sessions" :key="s.ticketId">
                    <td class="num">{{ s.ticketId }}</td>
                    <td class="num">{{ formatTime(s.startedAt) }}</td>
                    <td class="num">{{ formatTime(s.closedAt) }}</td>
                    <td class="num">{{ formatDuration(s.chargedMs) }}</td>
                    <td>
                      <span class="badge" :class="s.revoked ? 'err' : s.state === 'open' ? 'ok' : ''">
                        {{ sessionStateLabel(s) }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h3 class="sub-title">用户上传（{{ uploads.length }}）</h3>
            <div v-if="uploads.length === 0" class="state-box compact">暂无上传文件。</div>
            <div v-else class="upload-mini-grid">
              <div v-for="u in uploads" :key="`${u.kind}-${u.id}`" class="mini-card">
                <img :src="u.url" :alt="u.name" class="mini-thumb" />
                <div class="mini-meta">
                  <div class="truncate" :title="u.name">{{ u.name }}</div>
                  <div class="subtle num">{{ u.kind === 'garment' ? '衣服' : '人物' }} · {{ formatTime(u.createdAt) }}</div>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.detail-head h2 {
  margin: 0;
}

.summary-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  font-size: 12.5px;
}

.edit-row {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}

.edit-row .grow {
  flex: 1;
}

.save-btn {
  flex-shrink: 0;
}

.sub-title {
  margin: 6px 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.compact {
  padding: 14px 12px;
}

.upload-mini-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}

.mini-card {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
  overflow: hidden;
}

.mini-thumb {
  width: 100%;
  height: 110px;
  object-fit: cover;
  display: block;
  background: var(--bg-surface);
}

.mini-meta {
  padding: 6px 8px;
  font-size: 11.5px;
}
</style>
