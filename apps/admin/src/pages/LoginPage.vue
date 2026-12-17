<script setup lang="ts">
import { ref } from 'vue';
import { call, messageOf, setMe } from '../api';
import { navigate } from '../router';

const name = ref('');
const password = ref('');
const totpCode = ref('');
const errorText = ref('');
const submitting = ref(false);

async function submit(): Promise<void> {
  errorText.value = '';
  const trimmedName = name.value.trim();
  const code = totpCode.value.trim();
  if (!trimmedName) {
    errorText.value = '请输入管理员名';
    return;
  }
  if (!password.value) {
    errorText.value = '请输入密码';
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    errorText.value = '请输入 6 位数字验证码';
    return;
  }

  submitting.value = true;
  try {
    const user = await call('POST /login', undefined, {
      name: trimmedName,
      password: password.value,
      totpCode: code,
    });
    setMe(user);
    navigate('/overview');
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <main class="auth-shell">
    <section class="card login-card">
      <div class="auth-brand">
        <span class="brand-mark" aria-hidden="true">av</span>
        <div>
          <h1>avtryon 管理后台</h1>
          <p class="muted">使用管理员密码和手机验证码登录</p>
        </div>
      </div>

      <form class="stack" novalidate @submit.prevent="submit">
        <div class="field">
          <label for="login-name">管理员名</label>
          <input id="login-name" v-model="name" class="input" type="text" autocomplete="username" />
        </div>
        <div class="field">
          <label for="login-password">密码</label>
          <input id="login-password" v-model="password" class="input" type="password" autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="login-totp">6 位验证码</label>
          <input
            id="login-totp"
            v-model="totpCode"
            class="input num"
            type="text"
            inputmode="numeric"
            maxlength="6"
            placeholder="例如 123456"
            autocomplete="one-time-code"
          />
        </div>
        <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
        <button type="submit" class="btn btn-primary" :disabled="submitting">
          {{ submitting ? '登录中…' : '登录' }}
        </button>
      </form>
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

.login-card {
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  gap: 18px;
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
</style>
