<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CreatePlanRequest, PlanRow, UpdatePlanRequest } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { formatDuration, formatPrice } from '../format';

const plans = ref<PlanRow[]>([]);
const loading = ref(true);
const errorText = ref('');
const dialogOpen = ref(false);
const target = ref<PlanRow | null>(null);
const name = ref('');
const priceCents = ref('990');
const baseHours = ref('1');
const bonusHours = ref('0');
const level = ref('1');
const durationDays = ref('30');
const sort = ref('');
const formError = ref('');
const saving = ref(false);
const confirmState = ref<{ kind: 'delete' | 'disable'; plan: PlanRow } | null>(null);
const confirmBusy = ref(false);

const sortPlans = (list: PlanRow[]): PlanRow[] => [...list].sort((a, b) => a.sort - b.sort || a.id - b.id);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    plans.value = sortPlans([...(await call('GET /plans'))]);
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  target.value = null;
  name.value = '';
  priceCents.value = '990';
  baseHours.value = '1';
  bonusHours.value = '0';
  level.value = '1';
  durationDays.value = '30';
  sort.value = '';
  formError.value = '';
  dialogOpen.value = true;
}

function openEdit(plan: PlanRow): void {
  target.value = plan;
  name.value = plan.name;
  priceCents.value = String(plan.priceCents);
  baseHours.value = String(plan.baseMs / 3_600_000);
  bonusHours.value = String(plan.bonusMs / 3_600_000);
  level.value = String(plan.level);
  durationDays.value = String(plan.durationDays);
  sort.value = String(plan.sort);
  formError.value = '';
  dialogOpen.value = true;
}

async function submit(): Promise<void> {
  formError.value = '';
  const nextName = name.value.trim();
  const nextPrice = Number(priceCents.value);
  const nextBaseHours = Number(baseHours.value);
  const nextBonusHours = Number(bonusHours.value);
  const nextLevel = Number(level.value);
  const nextDurationDays = Number(durationDays.value);
  if (!nextName || [...nextName].length > 40) {
    formError.value = '套餐名称需要 1 到 40 个字';
    return;
  }
  if (!Number.isInteger(nextPrice) || nextPrice < 0 || nextPrice > 100_000_000) {
    formError.value = '价格需要是非负整数分';
    return;
  }
  if (!Number.isFinite(nextBaseHours) || nextBaseHours < 0 || !Number.isFinite(nextBonusHours) || nextBonusHours < 0) {
    formError.value = '时长需要是大于等于 0 的数字';
    return;
  }
  const baseMs = Math.round(nextBaseHours * 3_600_000);
  const bonusMs = Math.round(nextBonusHours * 3_600_000);
  if (baseMs + bonusMs <= 0) {
    formError.value = '基础时长与赠送时长之和需要大于 0';
    return;
  }
  if (!Number.isInteger(nextLevel) || nextLevel < 0 || nextLevel > 1000) {
    formError.value = '等级需要是 0 到 1000 的整数';
    return;
  }
  if (!Number.isInteger(nextDurationDays) || nextDurationDays < 0 || nextDurationDays > 3650) {
    formError.value = '有效天数需要是 0 到 3650 的整数';
    return;
  }
  let nextSort: number | undefined;
  if (sort.value.trim() !== '') {
    const n = Number(sort.value);
    if (!Number.isInteger(n) || Math.abs(n) > 1_000_000) {
      formError.value = '排序必须是整数';
      return;
    }
    nextSort = n;
  }
  const req: CreatePlanRequest = {
    name: nextName, priceCents: nextPrice, baseMs, bonusMs, level: nextLevel, durationDays: nextDurationDays,
    ...(nextSort === undefined ? {} : { sort: nextSort }),
  };
  saving.value = true;
  try {
    if (target.value) {
      const patch: UpdatePlanRequest = req;
      const updated = await call('PATCH /plans/:id', { id: target.value.id }, patch);
      plans.value = sortPlans(plans.value.map((p) => (p.id === updated.id ? updated : p)));
    } else {
      const created = await call('POST /plans', undefined, req);
      plans.value = sortPlans([...plans.value, created]);
    }
    dialogOpen.value = false;
  } catch (error) {
    formError.value = messageOf(error);
  } finally {
    saving.value = false;
  }
}

async function enablePlan(plan: PlanRow): Promise<void> {
  errorText.value = '';
  try {
    const updated = await call('PATCH /plans/:id', { id: plan.id }, { enabled: true });
    plans.value = sortPlans(plans.value.map((p) => (p.id === updated.id ? updated : p)));
  } catch (error) {
    errorText.value = messageOf(error);
  }
}

async function runConfirm(): Promise<void> {
  if (!confirmState.value) return;
  const { kind, plan } = confirmState.value;
  confirmBusy.value = true;
  errorText.value = '';
  try {
    if (kind === 'delete') {
      await call('DELETE /plans/:id', { id: plan.id });
      plans.value = plans.value.filter((p) => p.id !== plan.id);
    } else {
      const updated = await call('PATCH /plans/:id', { id: plan.id }, { enabled: false });
      plans.value = sortPlans(plans.value.map((p) => (p.id === updated.id ? updated : p)));
    }
    confirmState.value = null;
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
  <div class="stack">
    <div class="toolbar panel-actions">
      <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
      <button type="button" class="btn btn-primary" @click="openCreate">新增套餐</button>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div class="card">
      <div v-if="loading && plans.length === 0" class="state-box">正在加载套餐…</div>
      <div v-else-if="plans.length === 0" class="state-box">还没有套餐，点击「新增套餐」创建。</div>
      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>套餐</th>
              <th>价格</th>
              <th>基础时长</th>
              <th>赠送时长</th>
              <th>到账时长</th>
              <th>等级</th>
              <th>有效天数</th>
              <th>排序</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="plan in plans" :key="plan.id">
              <td>{{ plan.name }}</td>
              <td class="num">{{ formatPrice(plan.priceCents) }}</td>
              <td class="num">{{ formatDuration(plan.baseMs) }}</td>
              <td class="num">{{ formatDuration(plan.bonusMs) }}</td>
              <td class="num">{{ formatDuration(plan.creditsMs) }}</td>
              <td class="num">{{ plan.level }}</td>
              <td class="num">{{ plan.durationDays }}</td>
              <td class="num">{{ plan.sort }}</td>
              <td>
                <span class="badge" :class="plan.enabled ? 'ok' : 'err'">{{ plan.enabled ? '上架中' : '已下架' }}</span>
              </td>
              <td>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm" @click="openEdit(plan)">编辑</button>
                  <button v-if="plan.enabled" type="button" class="btn btn-sm" @click="confirmState = { kind: 'disable', plan }">下架</button>
                  <button v-else type="button" class="btn btn-sm" @click="enablePlan(plan)">上架</button>
                  <button type="button" class="btn btn-sm btn-danger" @click="confirmState = { kind: 'delete', plan }">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="dialogOpen" class="dialog-backdrop" role="dialog" aria-modal="true" :aria-label="target ? '编辑套餐' : '新增套餐'" @click.self="dialogOpen = false">
      <div class="dialog">
        <h2>{{ target ? '编辑套餐' : '新增套餐' }}</h2>
        <form class="dialog-body" novalidate @submit.prevent="submit">
          <div class="field">
            <label for="plan-name">套餐名称（1–40 字）</label>
            <input id="plan-name" v-model="name" class="input" maxlength="40" placeholder="例如：10 小时畅享版" />
          </div>
          <div class="field">
            <label for="plan-price">价格（分，1 元 = 100 分）</label>
            <input id="plan-price" v-model="priceCents" class="input num" type="number" step="1" min="0" />
          </div>
          <div class="field-row">
            <div class="field">
              <label for="plan-base">基础时长（小时）</label>
              <input id="plan-base" v-model="baseHours" class="input num" type="number" step="0.5" min="0" />
            </div>
            <div class="field">
              <label for="plan-bonus">赠送时长（小时）</label>
              <input id="plan-bonus" v-model="bonusHours" class="input num" type="number" step="0.5" min="0" />
            </div>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="plan-level">等级</label>
              <input id="plan-level" v-model="level" class="input num" type="number" step="1" min="0" />
            </div>
            <div class="field">
              <label for="plan-days">有效天数</label>
              <input id="plan-days" v-model="durationDays" class="input num" type="number" step="1" min="0" />
            </div>
            <div class="field">
              <label for="plan-sort">排序（可选）</label>
              <input id="plan-sort" v-model="sort" class="input num" type="number" step="1" placeholder="自动" />
            </div>
          </div>
          <div v-if="formError" class="alert" role="alert">{{ formError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="saving" @click="dialogOpen = false">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="saving">{{ saving ? '保存中…' : '保存' }}</button>
          </div>
        </form>
      </div>
    </div>

    <ConfirmDialog
      :open="confirmState !== null"
      :title="confirmState?.kind === 'delete' ? '确认删除套餐' : '确认下架套餐'"
      :message="
        confirmState?.kind === 'delete'
          ? `确定永久删除「${confirmState.plan.name}」吗？已生成的订单会保留。`
          : `下架「${confirmState?.plan.name ?? ''}」后，用户端将不再展示这个套餐。确定下架吗？`
      "
      :confirm-label="confirmState?.kind === 'delete' ? '确认删除' : '确认下架'"
      :busy="confirmBusy"
      @confirm="runConfirm"
      @cancel="confirmState = null"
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
</style>
