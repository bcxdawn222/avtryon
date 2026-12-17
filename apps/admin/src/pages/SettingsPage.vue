<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { Settings } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import { formatNumber } from '../format';

const MIN_PASSWORD = 12;

const settings = ref<Settings | null>(null);
const loading = ref(true);
const loadError = ref('');

const oldPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const totpCode = ref('');
const saving = ref(false);
const saveError = ref('');
const saveOk = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    settings.value = await call('GET /settings');
  } catch (error) {
    loadError.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

async function submitPassword(): Promise<void> {
  saveError.value = '';
  saveOk.value = false;
  const code = totpCode.value.trim();
  if (!oldPassword.value) {
    saveError.value = '请输入当前密码';
    return;
  }
  if (newPassword.value.length < MIN_PASSWORD) {
    saveError.value = `新密码至少需要 ${MIN_PASSWORD} 位`;
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    saveError.value = '两次输入的新密码不一致';
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    saveError.value = '请输入 6 位数字验证码';
    return;
  }

  saving.value = true;
  try {
    await call('POST /password', undefined, {
      oldPassword: oldPassword.value,
      newPassword: newPassword.value,
      totpCode: code,
    });
    oldPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    totpCode.value = '';
    saveOk.value = true;
  } catch (error) {
    saveError.value = messageOf(error);
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>设置</h1>
    </div>

    <div class="card">
      <h2 class="card-title">服务参数（只读）</h2>
      <div v-if="loadError" class="alert" role="alert">{{ loadError }}</div>
      <div v-else-if="loading && !settings" class="state-box">正在加载服务配置…</div>
      <dl v-else-if="settings" class="kv-grid">
        <div class="kv">
          <dt>模型</dt>
          <dd class="mono">{{ settings.model }}</dd>
        </div>
        <div class="kv">
          <dt>单次临时密钥上限</dt>
          <dd class="num">{{ formatNumber(settings.keyPointsLimit) }} 积分 / {{ formatNumber(settings.keyExpireSeconds) }} 秒</dd>
        </div>
        <div class="kv">
          <dt>Xmax 地址主机名</dt>
          <dd class="mono">{{ settings.xmaxHost }}</dd>
        </div>
        <div class="kv">
          <dt>Xmax 密钥后 4 位</dt>
          <dd class="mono">{{ settings.xmaxKeyLast4 ? `****${settings.xmaxKeyLast4}` : '未配置' }}</dd>
        </div>
        <div class="kv">
          <dt>服务版本</dt>
          <dd class="mono">{{ settings.version }}</dd>
        </div>
      </dl>
    </div>

    <div class="card pw-card">
      <h2 class="card-title">修改管理员密码</h2>
      <form class="stack" novalidate @submit.prevent="submitPassword">
        <div class="field">
          <label for="pw-old">当前密码</label>
          <input id="pw-old" v-model="oldPassword" class="input" type="password" autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="pw-new">新密码（至少 {{ MIN_PASSWORD }} 位）</label>
          <input id="pw-new" v-model="newPassword" class="input" type="password" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="pw-confirm">确认新密码</label>
          <input id="pw-confirm" v-model="confirmPassword" class="input" type="password" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="pw-totp">6 位验证码</label>
          <input
            id="pw-totp"
            v-model="totpCode"
            class="input num"
            type="text"
            inputmode="numeric"
            maxlength="6"
            placeholder="例如 123456"
            autocomplete="one-time-code"
          />
        </div>
        <div v-if="saveError" class="alert" role="alert">{{ saveError }}</div>
        <div v-if="saveOk" class="alert ok" role="status">密码已更新。</div>
        <div>
          <button type="submit" class="btn btn-primary" :disabled="saving">
            {{ saving ? '提交中…' : '更新密码' }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.kv-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 24px;
}

.kv {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kv dt {
  color: var(--text-secondary);
  font-size: 12px;
}

.kv dd {
  margin: 0;
  font-size: 13px;
}

.pw-card {
  max-width: 440px;
}
</style>
