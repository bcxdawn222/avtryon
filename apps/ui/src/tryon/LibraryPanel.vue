<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import CharacterUpload from './CharacterUpload.vue';
import GarmentUpload from './GarmentUpload.vue';
import { api, type Character, type Garment } from './api';
import {
  added, addedGarment, characters, choose, chosen, garments, me, mineLook, problem, refresh, remove, removeGarment, signIn, signOut, updateGarment,
} from './library';
import { garmentLook, type Look } from './look';

// Left column, after New Live's material library: sign-in, one tab per kind of look, and local upload.

type Tab = 'garments' | 'library' | 'mine';
const TABS: { id: Tab; label: string }[] = [
  { id: 'garments', label: '换衣服' },
  { id: 'library', label: '换角色' },
  { id: 'mine', label: '我上传的' },
];
const EMPTY: Record<Tab, string> = {
  garments: '还没有可换的衣服。',
  library: '素材准备中：原创形象和我们自己生成的虚构人物登记后会放在这里。',
  mine: '还没有上传。点下面的「本地上传」，每张图确认后才会上传。',
};

const tab = ref<Tab>('garments');
const code = ref('');
const uploading = ref<'garment' | 'character' | null>(null);
const editingId = ref<string | null>(null);
const editingName = ref('');
const savingName = ref(false);
const minutesLeft = computed(() => (me.value ? Math.max(0, Math.floor(me.value.balanceMs / 60_000)) : 0));
const shown = computed<{ look: Look; character?: Character; garment?: Garment }[]>(() => {
  if (tab.value === 'garments') return garments.value.map((g) => ({ look: garmentLook(g), garment: g }));
  if (tab.value === 'mine') return characters.value.map((c) => ({ look: mineLook(c), character: c }));
  return [];
});

async function login(): Promise<void> {
  await signIn(code.value);
  if (api.signedIn.value) code.value = '';
}

function openUpload(): void {
  if (tab.value === 'garments') uploading.value = 'garment';
  else if (tab.value === 'mine') uploading.value = 'character';
}

function uploaded(c: Character): void {
  added(c);
  tab.value = 'mine';
}

async function uploadedGarment(g: Garment): Promise<void> {
  await addedGarment(g);
  tab.value = 'garments';
}

async function drop(c: Character): Promise<void> {
  if (window.confirm('从列表里删掉这张人物图？')) await remove(c);
}

async function dropGarment(g: Garment): Promise<void> {
  if (!window.confirm(`从列表里删掉「${g.name}」？`)) return;
  if (editingId.value === g.id) editingId.value = null;
  await removeGarment(g);
}

function startRename(g: Garment): void {
  editingId.value = g.id;
  editingName.value = g.name;
}

function cancelRename(): void {
  editingId.value = null;
  editingName.value = '';
}

async function saveRename(g: Garment): Promise<void> {
  const next = editingName.value.trim();
  if (!next || savingName.value) return;
  if (next === g.name) {
    cancelRename();
    return;
  }
  savingName.value = true;
  try {
    if (await updateGarment(g, { name: next })) cancelRename();
  } finally {
    savingName.value = false;
  }
}

onMounted(refresh);
</script>

<template>
  <aside class="library">
    <div class="account">
      <form v-if="!api.signedIn.value" @submit.prevent="login">
        <input v-model="code" aria-label="邀请码" placeholder="输入邀请码登录" autocomplete="off" />
        <button class="primary" type="submit" :disabled="code.trim().length < 8">登录</button>
      </form>
      <template v-else>
        <div class="who">
          <svg class="ui-icon who-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M5 20a7 7 0 0 1 14 0" />
          </svg>
          <span>{{ me ? `${me.name} · 剩余 ${minutesLeft} 分钟` : '已登录' }}</span>
        </div>
        <button class="link" type="button" @click="signOut">退出登录</button>
      </template>
    </div>
    <div class="tabs" role="tablist" aria-label="素材分类">
      <button v-for="t in TABS" :key="t.id" role="tab" type="button" :aria-selected="tab === t.id" :class="{ on: tab === t.id }" @click="tab = t.id; cancelRename()">
        {{ t.label }}
      </button>
    </div>
    <div class="looks" role="tabpanel">
      <div v-if="!api.signedIn.value" class="empty-state">
        <div class="empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        </div>
        <p class="muted">登录后才能看到素材。</p>
      </div>
      <template v-else>
        <div v-for="item in shown" :key="item.look.key" class="look" :class="{ on: chosen?.key === item.look.key }">
          <button class="look-pick" type="button" :aria-pressed="chosen?.key === item.look.key" @click="choose(item.look)">
            <span class="look-thumb">
              <img :src="item.look.url" alt="" />
              <span v-if="chosen?.key === item.look.key" class="look-check" aria-hidden="true">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              </span>
            </span>
            <span class="look-name" :title="item.look.name">{{ item.look.name }}</span>
          </button>
          <button v-if="item.character" class="look-remove" type="button" :aria-label="`删除${item.look.name}`" @click="drop(item.character)">删除</button>
          <template v-else-if="item.garment?.mine">
            <button class="look-remove" type="button" :aria-label="`删除${item.look.name}`" @click="dropGarment(item.garment)">删除</button>
            <button class="look-rename" type="button" :aria-label="`改名${item.look.name}`" @click="startRename(item.garment)">改名</button>
            <form v-if="editingId === item.garment.id" class="look-edit" @submit.prevent="saveRename(item.garment)">
              <input v-model="editingName" type="text" maxlength="30" aria-label="修改衣服名字" @keydown.esc="cancelRename" />
              <div class="look-edit-actions">
                <button type="submit" :disabled="!editingName.trim() || savingName">保存</button>
                <button type="button" @click="cancelRename">取消</button>
              </div>
            </form>
          </template>
        </div>
        <div v-if="shown.length === 0" class="empty-state">
          <div class="empty-icon" aria-hidden="true">
            <svg v-if="tab === 'mine'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 16V4" />
              <path d="m7 9 5-5 5 5" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="9" cy="10" r="1.5" />
              <path d="m21 16-5-5-4 4-2-2-7 7" />
            </svg>
          </div>
          <p class="muted">{{ EMPTY[tab] }}</p>
        </div>
      </template>
    </div>
    <footer>
      <button class="secondary" type="button" :disabled="!api.signedIn.value || tab === 'library'" @click="openUpload">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 16V4" />
          <path d="m7 9 5-5 5 5" />
          <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
        <span>本地上传</span>
      </button>
      <button class="secondary" type="button" :disabled="!api.signedIn.value" @click="refresh">
        <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
        <span>刷新素材</span>
      </button>
    </footer>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <GarmentUpload v-if="uploading === 'garment'" @close="uploading = null" @uploaded="uploadedGarment" />
    <CharacterUpload v-if="uploading === 'character'" @close="uploading = null" @uploaded="uploaded" />
  </aside>
</template>

<style>
.library {
  display: flex;
  flex-direction: column;
  min-height: 580px;
  max-height: calc(100vh - 110px);
  padding: var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}

.library > .account button,
.library > footer button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast), opacity var(--transition-fast);
}

.library > .account button:hover:not(:disabled),
.library > footer button:hover:not(:disabled) {
  background: var(--bg-surface-hover);
  border-color: var(--border-strong);
}

.library > .account button.primary {
  border-color: transparent;
  background: var(--primary-bg);
  color: var(--primary-text);
  font-weight: 600;
}

.library > .account button.primary:hover:not(:disabled) {
  background: var(--primary-hover);
  border-color: transparent;
}

.library > footer button.secondary {
  background: var(--bg-surface);
  border-color: var(--border-subtle);
  color: var(--text-secondary);
}

.library > footer button.secondary:hover:not(:disabled) {
  background: var(--bg-surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.library > .account button:disabled,
.library > footer button:disabled {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  opacity: 0.55;
  cursor: not-allowed;
}

.library > .account button.link {
  border: 0;
  background: none;
  color: var(--text-secondary);
  padding: 4px 6px;
  font-size: 13px;
}

.library > .account button.link:hover:not(:disabled) {
  background: var(--bg-surface);
  color: var(--accent);
}

.library .account {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-3);
  margin-bottom: var(--space-3);
  border-bottom: 1px solid var(--border-subtle);
}

.library .account form {
  display: flex;
  gap: var(--space-2);
  width: 100%;
}

.library .account input {
  flex: 1;
  min-width: 0;
  padding: 7px 11px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-app);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  transition: border-color var(--transition-fast), background var(--transition-fast);
}

.library .account input::placeholder {
  color: var(--text-muted);
}

.library .account input:hover {
  border-color: var(--border-strong);
}

.library .account input:focus {
  border-color: var(--accent);
}

.library .who {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.library .who-icon {
  color: var(--accent);
}

.library .tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  padding: 3px;
  margin-bottom: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--bg-app);
  border: 1px solid var(--border-subtle);
}

.library .tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 4px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius-md) - 3px);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.library .tabs button:hover:not(.on) {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
}

.library .tabs button.on {
  border-color: var(--border-default);
  background: var(--bg-surface-active);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: none;
}

.library .looks {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 10px;
  align-content: start;
  overflow-y: auto;
  padding: 2px 2px 4px;
}

.library .empty-state {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: 48px var(--space-4);
  text-align: center;
}

.library .empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
}

.library .empty-icon svg {
  width: 22px;
  height: 22px;
}

.library .empty-state .muted {
  margin: 0;
  max-width: 240px;
  line-height: 1.55;
}

.library .look {
  position: relative;
  border: 1.5px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
  transition: border-color var(--transition-fast), transform var(--transition-fast), box-shadow var(--transition-fast);
}

.library .look:hover {
  border-color: var(--border-strong);
  box-shadow: none;
}

.library .look.on {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.library .look-pick {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  font-size: 12px;
  cursor: pointer;
}

.library .look-pick:hover {
  background: transparent;
  border-color: transparent;
}

.library .look-pick:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
  border-radius: calc(var(--radius-md) - 2px);
}

.library .look-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  background: #08090c;
}

.library .look-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 220ms ease;
}

.library .look:hover .look-thumb img {
  transform: scale(1.04);
}

.library .look-check {
  position: absolute;
  top: 6px;
  left: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-pill);
  background: var(--primary-bg);
  color: var(--primary-text);
  box-shadow: none;
}

.library .look-check svg {
  width: 13px;
  height: 13px;
}

.library .look-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  padding: 7px 8px;
  min-height: 48px;
  line-height: 1.4;
  color: var(--text-primary);
  background: var(--bg-surface);
}

.library .look.on .look-name {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.08);
}

.library .look-remove,
.library .look-rename {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: var(--radius-pill);
  font: inherit;
  font-size: 11px;
  line-height: 1.4;
  background: rgba(12, 14, 18, 0.78);
  color: var(--text-primary);
  cursor: pointer;
  backdrop-filter: blur(4px);
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}
.library .look-remove { top: 6px; }
.library .look-rename { top: 30px; }
.library .look-remove:hover:not(:disabled) { background: var(--danger-bg); border-color: transparent; color: var(--danger-text); }
.library .look-rename:hover:not(:disabled) { background: var(--bg-surface-active); border-color: var(--border-strong); }
.library .look-edit { display: flex; flex-direction: column; gap: 4px; padding: 6px; border-top: 1px solid var(--border-subtle); background: var(--bg-panel); }
.library .look-edit input { width: 100%; min-width: 0; padding: 4px 6px; border: 1px solid var(--border-default); border-radius: var(--radius-xs); background: var(--bg-app); color: var(--text-primary); font: inherit; font-size: 12px; }
.library .look-edit-actions { display: flex; gap: 4px; }
.library .look-edit-actions button { flex: 1; padding: 3px 4px; border: 1px solid var(--border-default); border-radius: var(--radius-xs); background: var(--bg-surface); color: var(--text-primary); font: inherit; font-size: 11px; cursor: pointer; }
.library .look-edit-actions button:hover:not(:disabled) { background: var(--bg-surface-hover); }
.library .look-edit-actions button:disabled { opacity: 0.55; cursor: not-allowed; }

.library footer {
  display: flex;
  gap: var(--space-2);
  padding-top: var(--space-3);
  margin-top: var(--space-3);
  border-top: 1px solid var(--border-subtle);
}

.library footer button {
  flex: 1;
  padding: 8px 10px;
}

.library .muted {
  color: var(--text-muted);
  font-size: 13px;
}

.library .problem {
  margin: var(--space-2) 0 0;
  padding: 8px 10px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 13px;
}
</style>
