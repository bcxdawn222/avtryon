<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AccountRow } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import AccountDetailDialog from '../components/AccountDetailDialog.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import InviteCodeDialog from '../components/InviteCodeDialog.vue';
import { formatDuration, formatTime } from '../format';

const accounts = ref<AccountRow[]>([]);
const loading = ref(true);
const errorText = ref('');

// Create modal
const createOpen = ref(false);
const createName = ref('');
const createMinutes = ref('');
const createNote = ref('');
const createError = ref('');
const creating = ref(false);

// Adjust modal
const adjustTarget = ref<AccountRow | null>(null);
const adjustMinutes = ref('');
const reclaim = ref(false);
const adjustReason = ref('');
const adjustError = ref('');
const adjusting = ref(false);

// One-time invite code modal
const inviteCode = ref('');
const inviteAccountName = ref('');
const inviteTitle = ref('');

// Detail modal
const detailAccount = ref<AccountRow | null>(null);

// Confirm modal (disable or reset invite)
const confirmState = ref<{
  kind: 'disable' | 'reset';
  account: AccountRow;
} | null>(null);
const confirmBusy = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    accounts.value = [...(await call('GET /accounts'))];
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  createName.value = '';
  createMinutes.value = '';
  createNote.value = '';
  createError.value = '';
  createOpen.value = true;
}

async function submitCreate(): Promise<void> {
  if (creating.value) return;
  createError.value = '';
  const name = createName.value.trim();
  const minutes = Number(createMinutes.value);
  const note = createNote.value.trim();
  if (!name || name.length > 30) {
    createError.value = '账号名需要 1 到 30 个字';
    return;
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60_000) {
    createError.value = '请输入 1 到 60000 之间的整分钟数';
    return;
  }
  if (note.length > 200) {
    createError.value = '备注不能超过 200 个字';
    return;
  }

  creating.value = true;
  try {
    const res = await call('POST /accounts', undefined, { name, hours: minutes / 60, note: note || undefined });
    accounts.value = [res.account, ...accounts.value];
    createOpen.value = false;
    inviteTitle.value = '账号已创建，请保存邀请码';
    inviteAccountName.value = res.account.name;
    inviteCode.value = res.inviteCode;
  } catch (error) {
    createError.value = messageOf(error);
  } finally {
    creating.value = false;
  }
}

function closeInvite(): void {
  inviteCode.value = '';
  inviteAccountName.value = '';
  inviteTitle.value = '';
}

function openAdjust(acc: AccountRow): void {
  adjustTarget.value = acc;
  adjustMinutes.value = '';
  reclaim.value = false;
  adjustReason.value = '';
  adjustError.value = '';
}

async function submitAdjust(): Promise<void> {
  if (!adjustTarget.value || adjusting.value) return;
  adjustError.value = '';
  const minutes = Number(adjustMinutes.value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60_000) {
    adjustError.value = '请输入 1 到 60000 之间的整分钟数';
    return;
  }
  adjusting.value = true;
  try {
    const updated = await call('POST /accounts/:id/adjust', { id: adjustTarget.value.id }, {
      hours: (reclaim.value ? -minutes : minutes) / 60,
      expectedBalanceMs: adjustTarget.value.balanceMs,
      reason: adjustReason.value.trim() || undefined,
    });
    replaceAccount(updated);
    adjustTarget.value = null;
  } catch (error) {
    adjustError.value = messageOf(error);
  } finally {
    adjusting.value = false;
  }
}

function replaceAccount(updated: AccountRow): void {
  accounts.value = accounts.value.map((a) => (a.id === updated.id ? updated : a));
  if (detailAccount.value?.id === updated.id) {
    detailAccount.value = updated;
  }
}

async function enableAccount(acc: AccountRow): Promise<void> {
  errorText.value = '';
  try {
    const updated = await call('PATCH /accounts/:id', { id: acc.id }, { disabled: false });
    replaceAccount(updated);
  } catch (error) {
    errorText.value = messageOf(error);
  }
}

async function runConfirm(): Promise<void> {
  if (!confirmState.value) return;
  const { kind, account } = confirmState.value;
  confirmBusy.value = true;
  errorText.value = '';
  try {
    if (kind === 'disable') {
      const updated = await call('PATCH /accounts/:id', { id: account.id }, { disabled: true });
      replaceAccount(updated);
      confirmState.value = null;
    } else {
      const res = await call('POST /accounts/:id/reset-invite', { id: account.id });
      confirmState.value = null;
      inviteTitle.value = '邀请码已重置';
      inviteAccountName.value = account.name;
      inviteCode.value = res.inviteCode;
    }
  } catch (error) {
    errorText.value = messageOf(error);
    confirmState.value = null;
  } finally {
    confirmBusy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>账号</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
        <button type="button" class="btn btn-primary" @click="openCreate">新建账号</button>
      </div>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>

    <div class="card">
      <div v-if="loading && accounts.length === 0" class="state-box">正在加载账号列表…</div>
      <div v-else-if="accounts.length === 0" class="state-box">还没有账号，点击右上角「新建账号」创建一个。</div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>名字</th>
              <th>备注</th>
              <th>剩余时长</th>
              <th>最近使用</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="acc in accounts" :key="acc.id">
              <td>
                <button type="button" class="btn-link name-btn" @click="detailAccount = acc">
                  <span v-if="acc.live" class="dot ok" title="正在使用" />
                  <span>{{ acc.name }}</span>
                </button>
              </td>
              <td class="muted truncate" :title="acc.note">{{ acc.note || '—' }}</td>
              <td class="num">{{ formatDuration(acc.balanceMs) }}</td>
              <td class="num muted">{{ formatTime(acc.lastUsedAt) }}</td>
              <td>
                <span class="badge" :class="acc.disabled ? 'err' : acc.live ? 'ok' : ''">
                  {{ acc.stopPending ? '关停待确认' : acc.disabled ? '已停用' : acc.live ? '使用中' : '正常' }}
                </span>
              </td>
              <td>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm" @click="openAdjust(acc)">分配 / 收回时长</button>
                  <button
                    v-if="!acc.disabled"
                    type="button"
                    class="btn btn-sm btn-danger"
                    @click="confirmState = { kind: 'disable', account: acc }"
                  >
                    停用
                  </button>
                  <button v-else type="button" class="btn btn-sm" @click="enableAccount(acc)">启用</button>
                  <button type="button" class="btn btn-sm" @click="confirmState = { kind: 'reset', account: acc }">
                    重置邀请码
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Create account dialog -->
    <div v-if="createOpen" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="新建账号" @click.self="createOpen = false">
      <div class="dialog">
        <h2>新建账号</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitCreate">
          <div class="field">
            <label for="new-acc-name">名字（1–30 字）</label>
            <input id="new-acc-name" v-model="createName" class="input" maxlength="30" placeholder="例如：直播间二号" />
          </div>
          <div class="field">
            <label for="new-acc-hours">初始时长（分钟）</label>
            <input id="new-acc-hours" v-model="createMinutes" class="input num" type="number" step="1" min="1" max="60000" />
          </div>
          <div class="field">
            <label for="new-acc-note">备注（可选）</label>
            <input id="new-acc-note" v-model="createNote" class="input" maxlength="200" placeholder="用途或使用者说明" />
          </div>
          <div v-if="createError" class="alert" role="alert">{{ createError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="creating" @click="createOpen = false">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="creating">{{ creating ? '创建中…' : '创建并生成邀请码' }}</button>
          </div>
        </form>
      </div>
    </div>

    <!-- Adjust time dialog -->
    <div v-if="adjustTarget" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="分配 / 收回时长" @click.self="!adjusting && (adjustTarget = null)">
      <div class="dialog">
        <h2>分配 / 收回时长：{{ adjustTarget.name }}</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitAdjust">
          <p class="muted current-bal">当前剩余：<span class="num">{{ formatDuration(adjustTarget.balanceMs) }}</span></p>
          <div class="field">
            <label for="adj-action">操作</label>
            <select id="adj-action" v-model="reclaim" class="input" :disabled="adjusting">
              <option :value="false">分配时长</option>
              <option :value="true">收回时长</option>
            </select>
          </div>
          <div class="field">
            <label for="adj-minutes">{{ reclaim ? '收回分钟数（最多收回当前余额）' : '分配分钟数' }}</label>
            <input id="adj-minutes" v-model="adjustMinutes" class="input num" type="number" step="1" min="1" max="60000" :disabled="adjusting" />
          </div>
          <div class="field">
            <label for="adj-reason">原因（可选）</label>
            <input id="adj-reason" v-model="adjustReason" class="input" maxlength="120" placeholder="例如：补充本周时长" />
          </div>
          <div v-if="adjustError" class="alert" role="alert">{{ adjustError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="adjusting" @click="adjustTarget = null">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="adjusting">{{ adjusting ? '提交中…' : reclaim ? '确认收回' : '确认分配' }}</button>
          </div>
        </form>
      </div>
    </div>

    <InviteCodeDialog :code="inviteCode" :account-name="inviteAccountName" :title="inviteTitle" @close="closeInvite" />

    <AccountDetailDialog :account="detailAccount" @close="detailAccount = null" @updated="replaceAccount" />

    <ConfirmDialog
      :open="confirmState !== null"
      :title="confirmState?.kind === 'disable' ? '确认停用账号' : '确认重置邀请码'"
      :message="
        confirmState?.kind === 'disable'
          ? `停用「${confirmState.account.name}」后，该账号不能登录和取票，正在进行的会话会在 10 秒内停止。确定停用吗？`
          : `重置「${confirmState?.account.name ?? ''}」的邀请码后，旧邀请码立刻失效，新邀请码只显示这一次。确定重置吗？`
      "
      :confirm-label="confirmState?.kind === 'disable' ? '确认停用' : '确认重置'"
      :busy="confirmBusy"
      @confirm="runConfirm"
      @cancel="confirmState = null"
    />
  </section>
</template>

<style scoped>
.name-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.current-bal {
  margin: 0;
  font-size: 12.5px;
}
</style>
