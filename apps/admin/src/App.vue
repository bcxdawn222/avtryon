<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { call, me, setMe } from './api';
import AccountsPage from './pages/AccountsPage.vue';
import AuditPage from './pages/AuditPage.vue';
import CharactersPage from './pages/CharactersPage.vue';
import CommercePage from './pages/CommercePage.vue';
import GarmentsPage from './pages/GarmentsPage.vue';
import LoginPage from './pages/LoginPage.vue';
import OverviewPage from './pages/OverviewPage.vue';
import SessionsPage from './pages/SessionsPage.vue';
import SettingsPage from './pages/SettingsPage.vue';
import SetupPage from './pages/SetupPage.vue';
import UploadsPage from './pages/UploadsPage.vue';
import { navigate, route, type AdminPageName } from './router';

type NavItem = {
  readonly id: Exclude<AdminPageName, 'setup' | 'login'>;
  readonly label: string;
  readonly icon: string;
};

const NAV: readonly NavItem[] = [
  { id: 'overview', label: '概览', icon: 'M4 13h6V4H4v9Zm10 7h6v-9h-6v9ZM4 20h6v-5H4v5Zm10-11h6V4h-6v5Z' },
  { id: 'accounts', label: '账号', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0' },
  { id: 'sessions', label: '会话', icon: 'M5 12h14M12 5l7 7-7 7' },
  { id: 'garments', label: '衣服库', icon: 'M8 4h8l3 4-3 2v10H8V10L5 8l3-4Z' },
  { id: 'characters', label: '角色库', icon: 'M4 19c0-3 3-5 8-5s8 2 8 5M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z' },
  { id: 'commerce', label: '商城', icon: 'M4 5h16l-2 12H6L4 5Zm4-2h8M9 21h.01M15 21h.01' },
  { id: 'uploads', label: '用户上传', icon: 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11m0-11-4 4m4-4 4 4' },
  { id: 'audit', label: '日志', icon: 'M6 5h12M6 10h12M6 15h8M6 20h6' },
  { id: 'settings', label: '设置', icon: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4' },
];

const checkingAuth = ref(false);
const signingOut = ref(false);
const isStandalone = computed(() => route.value.name === 'setup' || route.value.name === 'login');

async function ensureSignedIn(): Promise<void> {
  if (isStandalone.value || me.value || checkingAuth.value) return;
  checkingAuth.value = true;
  try {
    setMe(await call('GET /me'));
  } catch {
    setMe(null);
    if (!isStandalone.value) navigate('/login');
  } finally {
    checkingAuth.value = false;
  }
}

async function signOut(): Promise<void> {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    await call('POST /logout');
  } catch {
    // Still leave the session UI if the server already expired the cookie.
  } finally {
    setMe(null);
    signingOut.value = false;
    navigate('/login');
  }
}

onMounted(ensureSignedIn);
watch(
  () => route.value.name,
  () => {
    void ensureSignedIn();
  },
);
</script>

<template>
  <SetupPage v-if="route.name === 'setup'" :token="route.token" />
  <LoginPage v-else-if="route.name === 'login'" />

  <div v-else class="shell">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">av</span>
        <span>avtryon 后台</span>
      </div>
      <nav class="nav" aria-label="后台导航">
        <button
          v-for="item in NAV"
          :key="item.id"
          type="button"
          :class="{ on: route.name === item.id }"
          :aria-current="route.name === item.id ? 'page' : undefined"
          @click="navigate(`/${item.id}`)"
        >
          <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="item.icon" />
          </svg>
          <span>{{ item.label }}</span>
        </button>
      </nav>
    </aside>

    <div class="main-col">
      <header class="topbar">
        <div class="topbar-spacer" />
        <div class="topbar-user">
          <span class="muted">{{ me?.name ?? '…' }}</span>
          <button type="button" class="btn btn-sm" :disabled="signingOut" @click="signOut">退出</button>
        </div>
      </header>

      <main class="content">
        <div v-if="checkingAuth && !me" class="card state-box">正在验证登录状态…</div>
        <template v-else-if="me">
          <OverviewPage v-if="route.name === 'overview'" />
          <AccountsPage v-else-if="route.name === 'accounts'" />
          <SessionsPage v-else-if="route.name === 'sessions'" />
          <GarmentsPage v-else-if="route.name === 'garments'" />
          <CharactersPage v-else-if="route.name === 'characters'" />
          <CommercePage v-else-if="route.name === 'commerce'" />
          <UploadsPage v-else-if="route.name === 'uploads'" />
          <AuditPage v-else-if="route.name === 'audit'" />
          <SettingsPage v-else-if="route.name === 'settings'" />
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  min-height: 100vh;
  background: var(--bg-app);
}

.sidebar {
  display: flex;
  flex-direction: column;
  padding: 12px 8px;
  background: var(--bg-panel);
  border-right: 1px solid var(--border-subtle);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 14px;
  font-size: 14px;
  font-weight: 600;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  background: var(--primary-bg);
  color: var(--primary-text);
  font-size: 11px;
  font-weight: 700;
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav button {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 31px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
}

.nav button:hover {
  background: var(--bg-surface-hover);
  color: var(--text-primary);
}

.nav button.on {
  background: var(--bg-surface-active);
  color: var(--text-primary);
}

.main-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 100vh;
}

.topbar {
  display: flex;
  align-items: center;
  height: 44px;
  padding: 0 20px;
  background: var(--bg-panel);
  border-bottom: 1px solid var(--border-subtle);
}

.topbar-spacer {
  flex: 1;
}

.topbar-user {
  display: flex;
  align-items: center;
  gap: 10px;
}

.content {
  flex: 1;
  min-width: 0;
  padding: 18px 22px 28px;
}
</style>
