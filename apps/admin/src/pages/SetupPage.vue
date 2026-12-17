<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import type { SetupInfo } from '../../../../services/api/src/admin/contract';
import { call, messageOf, setMe } from '../api';
import { formatTime } from '../format';
import { navigate } from '../router';

const MIN_PASSWORD = 12;

const props = defineProps<{
  token: string;
}>();

const info = ref<SetupInfo | null>(null);
const qrDataUrl = ref('');
const loading = ref(true);
const loadError = ref('');

const password = ref('');
const confirmPassword = ref('');
const totpCode = ref('');
const submitError = ref('');
const submitting = ref(false);
const copied = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  info.value = null;
  qrDataUrl.value = '';
  try {
    const data = await call('GET /setup/:token', { token: props.token });
    info.value = data;
    try {
      qrDataUrl.value = await QRCode.toDataURL(data.otpauthUrl, {
        width: 184,
        margin: 2,
        color: { dark: '#111111', light: '#ffffff' },
      });
    } catch {
      qrDataUrl.value = '';
    }
  } catch (error) {
    loadError.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

async function copySecret(): Promise<void> {
  if (!info.value) return;
  try {
    await navigator.clipboard.writeText(info.value.totpSecret);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

async function submit(): Promise<void> {
  submitError.value = '';
  const code = totpCode.value.trim();
  if (password.value.length < MIN_PASSWORD) {
    submitError.value = `密码至少需要 ${MIN_PASSWORD} 位`;
    return;
  }
  if (password.value !== confirmPassword.value) {
    submitError.value = '两次输入的密码不一致';
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    submitError.value = '请输入 6 位数字验证码';
    return;
  }

  submitting.value = true;
  try {
    const user = await call('POST /setup', undefined, {
      token: props.token,
      password: password.value,
      totpCode: code,
    });
    setMe(user);
    navigate('/overview');
  } catch (error) {
    submitError.value = messageOf(error);
  } finally {
    submitting.value = false;
  }
}

onMounted(load);
watch(() => props.token, load);
</script>

<template>
  <main class="auth-shell">
    <section class="card auth-card setup-card">
      <div class="auth-brand">
        <span class="brand-mark" aria-hidden="true">av</span>
        <div>
          <h1>初始化管理员账号</h1>
          <p class="muted">设置密码并绑定手机认证器（TOTP）</p>
        </div>
      </div>

      <div v-if="loading" class="state-box">正在验证设置链接…</div>
      <div v-else-if="loadError" class="stack">
        <div class="alert" role="alert">{{ loadError }}</div>
        <button type="button" class="btn" @click="navigate('/login')">返回登录页</button>
      </div>

      <template v-else-if="info">
        <div class="meta-bar">
          <span>管理员：<strong>{{ info.name }}</strong></span>
          <span class="muted">链接有效期至 <span class="num">{{ formatTime(info.expiresAt) }}</span></span>
        </div>

        <div class="totp-box">
          <div class="qr-wrap">
            <img v-if="qrDataUrl" :src="qrDataUrl" alt="绑定认证器二维码" width="168" height="168" />
            <div v-else class="qr-fallback">请使用右侧密钥手动绑定</div>
          </div>
          <div class="totp-info">
            <div class="totp-title">1. 用手机认证器扫码（Google / Microsoft Authenticator 等）</div>
            <p class="muted">扫不了码时，在认证器里选择「输入设置密钥」，填入下面这串密钥：</p>
            <div class="secret-row">
              <code class="mono secret-code">{{ info.totpSecret }}</code>
              <button type="button" class="btn btn-sm" @click="copySecret">{{ copied ? '已复制' : '复制密钥' }}</button>
            </div>
          </div>
        </div>

        <form class="stack" novalidate @submit.prevent="submit">
          <div class="totp-title">2. 设置登录密码并输入认证器里的 6 位验证码</div>
          <div class="field">
            <label for="setup-password">新密码（至少 {{ MIN_PASSWORD }} 位）</label>
            <input id="setup-password" v-model="password" class="input" type="password" autocomplete="new-password" />
          </div>
          <div class="field">
            <label for="setup-confirm">确认新密码</label>
            <input id="setup-confirm" v-model="confirmPassword" class="input" type="password" autocomplete="new-password" />
          </div>
          <div class="field">
            <label for="setup-totp">6 位动态验证码</label>
            <input
              id="setup-totp"
              v-model="totpCode"
              class="input num"
              type="text"
              inputmode="numeric"
              maxlength="6"
              placeholder="例如 123456"
              autocomplete="one-time-code"
            />
          </div>
          <div v-if="submitError" class="alert" role="alert">{{ submitError }}</div>
          <button type="submit" class="btn btn-primary" :disabled="submitting">
            {{ submitting ? '正在完成设置…' : '完成设置并登录' }}
          </button>
        </form>
      </template>
    </section>
  </main>
</template>

<style scoped>
.auth-shell {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.setup-card {
  width: 100%;
  max-width: 560px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.auth-brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.auth-brand h1 {
  margin: 0;
  font-size: 17px;
}

.auth-brand p {
  margin: 2px 0 0;
  font-size: 12.5px;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  background: var(--primary-bg);
  color: var(--primary-text);
  font-size: 13px;
  font-weight: 700;
}

.meta-bar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  font-size: 12.5px;
}

.totp-box {
  display: flex;
  gap: 16px;
  padding: 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-app);
}

.qr-wrap {
  flex-shrink: 0;
  width: 168px;
  height: 168px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
}

.qr-fallback {
  padding: 12px;
  color: #222222;
  font-size: 12px;
  text-align: center;
}

.totp-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.totp-info p {
  margin: 0;
  font-size: 12.5px;
}

.totp-title {
  font-weight: 600;
  font-size: 13px;
}

.secret-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
}

.secret-code {
  font-size: 12.5px;
  word-break: break-all;
  user-select: all;
}
</style>
