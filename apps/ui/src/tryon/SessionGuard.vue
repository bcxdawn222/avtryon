<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { cameraVideo } from '../camera/feed';
import { api } from './api';
import {
  BALANCE_REFRESH_MS,
  createBalanceGuardState,
  createSessionTimerState,
  dismissBalanceReminder,
  stepBalanceGuard,
  stepSessionTimer,
  syncBalance,
  type BalanceGuardState,
  type BalanceReminder,
  type SessionUsageSummary,
} from './guard';
import {
  IDLE_SAMPLE_MS,
  acknowledgeIdleFrame,
  createIdleFrameState,
  createThumbnailSampler,
  stepIdleFrame,
  type IdleFrameState,
} from './idle';
import { me, refresh } from './library';
import { tryon } from './tryon';

// Non-modal guard strips under the preview: idle countdown, low-balance reminders, auto-stop notices, and last-session
// estimated usage. All decision logic stays in idle.ts and guard.ts; this component only runs the timer and renders.

const props = defineProps<{
  readonly startBlocked?: string | null;
}>();

const idleWarning = ref<string | null>(null);
const balanceReminder = ref<BalanceReminder | null>(null);
const stopNotice = ref<string | null>(null);
const lastSummary = ref<SessionUsageSummary | null>(null);

const hasAny = computed(() =>
  Boolean(props.startBlocked || idleWarning.value || balanceReminder.value || stopNotice.value || lastSummary.value),
);

const sampler = createThumbnailSampler();
let idleState: IdleFrameState = createIdleFrameState();
let balanceState: BalanceGuardState = createBalanceGuardState();
let timerState = createSessionTimerState();
let intervalId: ReturnType<typeof setInterval> | null = null;
let refreshingBalance = false;
let lastBalanceFetchAt = -Infinity;

const now = () => performance.now();
const isRunning = () => tryon.status.value.kind === 'starting' || tryon.status.value.kind === 'on';

async function refreshBalanceNow(t: number): Promise<void> {
  if (!api.signedIn.value || refreshingBalance) return;
  refreshingBalance = true;
  lastBalanceFetchAt = t;
  try {
    const fresh = await api.me();
    me.value = fresh;
    if (isRunning()) {
      balanceState = syncBalance(balanceState, fresh.balanceMs, now());
    }
  } catch {
    // Keep estimating from the last known balance until the next refresh window.
  } finally {
    refreshingBalance = false;
  }
}

function stopLoop(): void {
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

function tick(): void {
  if (!isRunning()) return;
  const t = now();

  const gray = sampler.sample(cameraVideo);
  if (gray !== null) {
    const idleRes = stepIdleFrame(idleState, gray, t);
    idleState = idleRes.state;
    if (idleRes.decision.shouldStop) {
      idleWarning.value = null;
      balanceReminder.value = null;
      stopNotice.value = idleRes.decision.prompt;
      tryon.stop('automatic');
      void refresh();
      return;
    }
    idleWarning.value = idleRes.decision.phase === 'warning' ? idleRes.decision.prompt : null;
  }

  const balRes = stepBalanceGuard(balanceState, t);
  balanceState = balRes.state;
  if (balRes.decision.shouldStop) {
    idleWarning.value = null;
    balanceReminder.value = null;
    stopNotice.value = balRes.decision.stopMessage;
    tryon.stop('automatic');
    void refresh();
    return;
  }
  balanceReminder.value = balRes.decision.reminder;
  if (balRes.decision.needsRefresh && t - lastBalanceFetchAt >= BALANCE_REFRESH_MS) {
    void refreshBalanceNow(t);
  }
}

function startLoop(): void {
  stopLoop();
  intervalId = setInterval(tick, IDLE_SAMPLE_MS);
}

function continueGeneration(): void {
  const res = acknowledgeIdleFrame(idleState);
  idleState = res.state;
  idleWarning.value = null;
}

function dismissReminder(): void {
  balanceState = dismissBalanceReminder(balanceState);
  balanceReminder.value = null;
}

watch(
  tryon.status,
  (s, prev) => {
    const t = now();
    const wasRunning = prev?.kind === 'starting' || prev?.kind === 'on';
    const nowRunning = s.kind === 'starting' || s.kind === 'on';

    const timerRes = stepSessionTimer(timerState, s.kind, t);
    timerState = timerRes.state;
    if (timerRes.summary) {
      lastSummary.value = timerRes.summary;
    }

    if (nowRunning && !wasRunning) {
      idleState = createIdleFrameState();
      balanceState = createBalanceGuardState();
      idleWarning.value = null;
      balanceReminder.value = null;
      stopNotice.value = null;
      lastSummary.value = null;
      if (me.value) {
        balanceState = syncBalance(balanceState, me.value.balanceMs, t);
        const initial = stepBalanceGuard(balanceState, t);
        balanceState = initial.state;
        balanceReminder.value = initial.decision.reminder;
      }
      void refreshBalanceNow(t);
      startLoop();
    } else if (!nowRunning && wasRunning) {
      stopLoop();
      idleState = createIdleFrameState();
      idleWarning.value = null;
      balanceReminder.value = null;
    }
  },
  { flush: 'sync' },
);

watch(me, (account) => {
  if (account && isRunning()) {
    balanceState = syncBalance(balanceState, account.balanceMs, now());
  }
});

watch(api.signedIn, (signedIn) => {
  if (!signedIn) {
    stopLoop();
    idleState = createIdleFrameState();
    balanceState = createBalanceGuardState();
    timerState = createSessionTimerState();
    idleWarning.value = null;
    balanceReminder.value = null;
    stopNotice.value = null;
    lastSummary.value = null;
  }
});

onUnmounted(stopLoop);
</script>

<template>
  <div v-if="hasAny" class="session-guard">
    <div v-if="idleWarning" class="guard-bar warn" role="status" aria-live="polite">
      <span class="guard-text">{{ idleWarning }}</span>
      <button type="button" class="guard-btn primary" @click="continueGeneration">继续生成</button>
    </div>

    <div
      v-if="balanceReminder"
      class="guard-bar"
      :class="balanceReminder.level === '2m' ? 'danger' : 'warn'"
      role="status"
      aria-live="polite"
    >
      <span class="guard-text">{{ balanceReminder.message }}</span>
      <button type="button" class="guard-btn" aria-label="关闭时长提醒" @click="dismissReminder">知道了</button>
    </div>

    <div v-if="startBlocked" class="guard-bar warn" role="status" aria-live="polite">
      <span class="guard-text">{{ startBlocked }}</span>
    </div>

    <div v-if="stopNotice" class="guard-bar danger" role="status" aria-live="polite">
      <span class="guard-text">{{ stopNotice }}</span>
    </div>

    <p v-if="lastSummary" class="guard-summary" role="status" aria-live="polite">
      {{ lastSummary.text }}
    </p>
  </div>
</template>

<style scoped>
.session-guard {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.guard-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 8px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 13px;
}

.guard-bar.warn {
  border-color: var(--warning-border);
  background: var(--warning-bg);
}

.guard-bar.danger {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger-text);
}

.guard-text {
  line-height: 1.4;
}

.session-guard .guard-btn {
  flex-shrink: 0;
  padding: 4px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.session-guard .guard-btn:hover {
  background: var(--bg-surface-hover);
}

.session-guard .guard-btn.primary {
  border-color: transparent;
  background: var(--primary-bg);
  color: var(--primary-text);
  font-weight: 600;
}

.session-guard .guard-btn.primary:hover {
  background: var(--primary-hover);
}

.guard-summary {
  margin: 0;
  padding: 6px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
</style>
