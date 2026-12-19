<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { voice } from '../audio/voice';
import { camera } from '../camera/camera';
import { inHost } from '../host';
import { readout, sharedWithHost } from '../output';
import { api, messageOf } from '../tryon/api';
import { chosen } from '../tryon/library';
import Guides from './Guides.vue';
import {
  CHECK_TITLES,
  evaluateChecks,
  probeHealth,
  summarizeChecks,
  type AccountSnapshot,
  type ServiceSnapshot,
} from './checks';

// Collects the raw state snapshot (reactive local state + /api/health & api.me()) and renders the results produced
// by checks.ts.

const apiBase = __API_BASE__;
const desktop = inHost();
const checking = ref(false);
const service = ref<ServiceSnapshot | null>(null);
const account = ref<AccountSnapshot>({ kind: 'signedOut' });
let runId = 0;

const currentAccount = computed<AccountSnapshot>(() => (api.signedIn.value ? account.value : { kind: 'signedOut' }));

const results = computed(() => {
  if (!service.value) return [];
  return evaluateChecks({
    camera: camera.status.value,
    service: service.value,
    account: currentAccount.value,
    vcam: { inHost: desktop, sharedWithHost: sharedWithHost.value, readout: readout.value },
    chosen: chosen.value,
    audio: {
      enabled: voice.state.enabled,
      running: voice.state.running,
      error: voice.state.error,
      output: voice.state.outputs.find((d) => d.deviceId === voice.state.outputDeviceId)?.label ?? '',
    },
  });
});

const summary = computed(() => (results.value.length > 0 ? summarizeChecks(results.value) : null));

async function fetchAccount(): Promise<AccountSnapshot> {
  if (!api.signedIn.value) return { kind: 'signedOut' };
  try {
    const me = await api.me();
    return { kind: 'ok', name: me.name, balanceMs: me.balanceMs };
  } catch (error) {
    if (!api.signedIn.value) return { kind: 'signedOut' };
    return { kind: 'error', message: messageOf(error) };
  }
}

async function run(): Promise<void> {
  const mine = ++runId;
  checking.value = true;
  const [svc, acc] = await Promise.all([probeHealth(apiBase), fetchAccount()]);
  if (mine !== runId) return;
  service.value = svc;
  account.value = acc;
  checking.value = false;
}

watch(
  () => api.signedIn.value,
  (signedIn) => {
    if (signedIn) void run();
    else account.value = { kind: 'signedOut' };
  },
);

onMounted(() => {
  void run();
});
</script>

<template>
  <section class="prelive">
    <header class="head">
      <div class="title-group">
        <h2>开播检查</h2>
        <p v-if="summary" class="verdict" role="status" aria-live="polite">
          <span class="dot" :class="summary.level" aria-hidden="true" />
          <span>{{ summary.text }}</span>
        </p>
        <p v-else class="verdict muted" role="status">正在检查…</p>
      </div>
      <button class="recheck" type="button" :disabled="checking" @click="run">
        {{ checking ? '检查中…' : '重新检查' }}
      </button>
    </header>

    <ul v-if="results.length > 0" class="checklist" aria-label="开播检查项">
      <li v-for="item in results" :key="item.id" class="row">
        <span class="dot" :class="item.level" aria-hidden="true" />
        <span class="name">{{ CHECK_TITLES[item.id] }}</span>
        <div class="detail">
          <span class="text">{{ item.text }}</span>
          <span v-if="item.fix" class="fix">{{ item.fix }}</span>
        </div>
      </li>
    </ul>

    <Guides />
  </section>
</template>

<style scoped>
.prelive {
  max-width: 760px;
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.title-group {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.verdict {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 2px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--bg-panel);
  color: var(--text-primary);
  font-size: 12px;
}

.verdict.muted {
  color: var(--text-muted);
}

.recheck {
  padding: 5px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}

.recheck:hover:not(:disabled) {
  background: var(--bg-surface-hover);
  border-color: var(--border-strong);
}

.recheck:disabled {
  opacity: 0.55;
  cursor: default;
}

.checklist {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-panel);
  overflow: hidden;
}

.row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-subtle);
  transition: background var(--transition-fast);
}

.row:last-child {
  border-bottom: 0;
}

.row:hover {
  background: var(--bg-surface-hover);
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  flex-shrink: 0;
  background: var(--text-muted);
}

.row .dot {
  margin-top: 6px;
}

.dot.ok {
  background: var(--success);
}

.dot.warn {
  background: var(--warning);
}

.dot.bad {
  background: var(--danger);
}

.dot.skip {
  background: var(--text-muted);
}

.name {
  width: 92px;
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
}

.detail {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.text {
  color: var(--text-primary);
  font-size: 13px;
}

.fix {
  color: var(--text-muted);
  font-size: 12px;
}
</style>
