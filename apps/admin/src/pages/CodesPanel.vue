<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CreateCodesRequest, RedeemCodeRow } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { CODE_STATUS_LABELS, formatDuration, formatTime } from '../format';

const codes = ref<RedeemCodeRow[]>([]);
const loading = ref(true);
const errorText = ref('');
const genOpen = ref(false);
const genAmount = ref('1');
const genUnit = ref<'hours' | 'minutes'>('hours');
const genCount = ref('10');
const genBatch = ref('');
const genNote = ref('');
const genError = ref('');
const generating = ref(false);
const generatedCodes = ref<string[]>([]);
const generatedBatch = ref('');
const copied = ref(false);
const copyError = ref('');
const voidTarget = ref<RedeemCodeRow | null>(null);
const voidBusy = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    codes.value = [...(await call('GET /codes', { limit: 500 }))];
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openGenerate(): void {
  genAmount.value = '1';
  genUnit.value = 'hours';
  genCount.value = '10';
  genBatch.value = '';
  genNote.value = '';
  genError.value = '';
  genOpen.value = true;
}

async function submitGenerate(): Promise<void> {
  genError.value = '';
  const amount = Number(genAmount.value);
  const count = Number(genCount.value);
  if (!Number.isFinite(amount) || amount <= 0) {
    genError.value = '时长需要大于 0';
    return;
  }
  if (!Number.isInteger(count) || count < 1 || count > 500) {
    genError.value = '数量需要是 1 到 500 的整数';
    return;
  }
  if (genBatch.value.trim().length > 64) {
    genError.value = '批次不能超过 64 个字';
    return;
  }
  if ([...genNote.value.trim()].length > 200) {
    genError.value = '备注不能超过 200 个字';
    return;
  }
  const request: CreateCodesRequest = {
    count,
    ...(genUnit.value === 'hours' ? { hours: amount } : { minutes: amount }),
    batch: genBatch.value.trim() || undefined,
    note: genNote.value.trim() || undefined,
  };
  generating.value = true;
  try {
    const res = await call('POST /codes', undefined, request);
    generatedCodes.value = [...res.codes];
    generatedBatch.value = res.batch;
    copied.value = false;
    copyError.value = '';
    genOpen.value = false;
    await load();
  } catch (error) {
    genError.value = messageOf(error);
  } finally {
    generating.value = false;
  }
}

function closeGenerated(): void {
  generatedCodes.value = [];
  generatedBatch.value = '';
  copied.value = false;
  copyError.value = '';
}

async function copyCodes(): Promise<void> {
  copyError.value = '';
  try {
    await navigator.clipboard.writeText(generatedCodes.value.join('\n'));
    copied.value = true;
  } catch {
    copyError.value = '浏览器未允许自动复制，请手动选中上方卡密复制';
  }
}

async function confirmVoid(): Promise<void> {
  if (!voidTarget.value) return;
  voidBusy.value = true;
  errorText.value = '';
  try {
    const updated = await call('POST /codes/void', undefined, { id: voidTarget.value.id });
    codes.value = codes.value.map((c) => (c.id === updated.id ? updated : c));
    voidTarget.value = null;
  } catch (error) {
    errorText.value = messageOf(error);
    voidTarget.value = null;
  } finally {
    voidBusy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="stack">
    <div class="toolbar panel-actions">
      <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      <button type="button" class="btn btn-primary" @click="openGenerate">生成卡密</button>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div class="card">
      <div v-if="loading && codes.length === 0" class="state-box">正在加载卡密…</div>
      <div v-else-if="codes.length === 0" class="state-box">还没有卡密，点击「生成卡密」创建一批。</div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>面额</th>
              <th>批次</th>
              <th>状态</th>
              <th>备注</th>
              <th>创建时间</th>
              <th>兑换信息</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="code in codes" :key="code.id">
              <td class="num">#{{ code.id }}</td>
              <td class="num">{{ formatDuration(code.amountMs) }}</td>
              <td class="mono">{{ code.batch || '—' }}</td>
              <td>
                <span class="badge" :class="code.status === 'unused' ? 'ok' : code.status === 'redeemed' ? 'warn' : 'err'">
                  {{ CODE_STATUS_LABELS[code.status] }}
                </span>
              </td>
              <td class="muted truncate" :title="code.note">{{ code.note || '—' }}</td>
              <td class="num muted">{{ formatTime(code.createdAt) }}</td>
              <td class="muted">
                <template v-if="code.redeemedAt">
                  {{ code.redeemedByName || `账号 #${code.redeemedBy ?? '?'}` }} · {{ formatTime(code.redeemedAt) }}
                </template>
                <template v-else-if="code.voidedAt">{{ formatTime(code.voidedAt) }} 作废</template>
                <template v-else>—</template>
              </td>
              <td>
                <div class="row-actions">
                  <button v-if="code.status === 'unused'" type="button" class="btn btn-sm btn-danger" @click="voidTarget = code">作废</button>
                  <span v-else class="subtle">—</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="genOpen" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="生成卡密" @click.self="genOpen = false">
      <div class="dialog">
        <h2>生成卡密</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitGenerate">
          <div class="field-row">
            <div class="field">
              <label for="gen-amount">单张时长</label>
              <input id="gen-amount" v-model="genAmount" class="input num" type="number" step="0.5" min="0.01" />
            </div>
            <div class="field">
              <label for="gen-unit">单位</label>
              <select id="gen-unit" v-model="genUnit" class="select">
                <option value="hours">小时</option>
                <option value="minutes">分钟</option>
              </select>
            </div>
            <div class="field">
              <label for="gen-count">数量（1–500）</label>
              <input id="gen-count" v-model="genCount" class="input num" type="number" step="1" min="1" max="500" />
            </div>
          </div>
          <div class="field">
            <label for="gen-batch">批次（可选，最多 64 字）</label>
            <input id="gen-batch" v-model="genBatch" class="input" maxlength="64" placeholder="例如：VIP2026" />
          </div>
          <div class="field">
            <label for="gen-note">备注（可选，最多 200 字）</label>
            <input id="gen-note" v-model="genNote" class="input" maxlength="200" placeholder="例如：活动赠送" />
          </div>
          <p class="muted confirm-line">卡密明文只在生成后显示一次，数据库只保存哈希。</p>
          <div v-if="genError" class="alert" role="alert">{{ genError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="generating" @click="genOpen = false">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="generating">{{ generating ? '生成中…' : '生成' }}</button>
          </div>
        </form>
      </div>
    </div>

    <div v-if="generatedCodes.length > 0" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="生成结果" @click.self="closeGenerated">
      <div class="dialog wide">
        <h2>已生成 {{ generatedCodes.length }} 张卡密</h2>
        <div class="dialog-body">
          <p class="muted confirm-line">批次：<span class="mono">{{ generatedBatch }}</span></p>
          <div class="alert warn">卡密只显示这一次。关闭弹窗后系统不再保存明文，请立刻复制保存。</div>
          <textarea class="textarea mono codes-box" readonly :value="generatedCodes.join('\n')" data-testid="generated-codes" rows="10" />
          <p v-if="copyError" class="alert" role="alert">{{ copyError }}</p>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="copyCodes">{{ copied ? '已复制' : '复制全部' }}</button>
          <button type="button" class="btn btn-primary" @click="closeGenerated">我已保存，关闭</button>
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="voidTarget !== null"
      title="确认作废卡密"
      :message="voidTarget ? `确定作废卡密 #${voidTarget.id}（${formatDuration(voidTarget.amountMs)}）吗？作废后无法再兑换。` : ''"
      confirm-label="确认作废"
      :busy="voidBusy"
      @confirm="confirmVoid"
      @cancel="voidTarget = null"
    />
  </div>
</template>

<style scoped>
.panel-actions {
  justify-content: flex-end;
}

.field-row {
  display: flex;
  gap: var(--space-2);
}

.field-row > .field {
  flex: 1;
  min-width: 0;
}

.confirm-line {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
}

.codes-box {
  min-height: 160px;
  font-size: 12.5px;
  line-height: 1.6;
  user-select: all;
}
</style>
