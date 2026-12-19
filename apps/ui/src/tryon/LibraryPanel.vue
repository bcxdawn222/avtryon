<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import CharacterUpload from './CharacterUpload.vue';
import LoginDialog from './LoginDialog.vue';
import GarmentUpload from './GarmentUpload.vue';
import { api, type CatalogCharacter, type Character, type Garment } from './api';
import {
  added, addedGarment, catalogCharacters, characters, choose, chosen, garments, me, mineLook, officialLook, problem, refresh, remove, removeGarment, signOut, updateGarment,
} from './library';
import { garmentLook, type Look } from './look';
import { PRESET_CATEGORIES } from './preset-categories';

type Tab = 'garments' | 'library' | 'mine';
const TABS: { id: Tab; label: string }[] = [
  { id: 'garments', label: '换衣服' },
  { id: 'library', label: '官方素材' },
  { id: 'mine', label: '我上传的' },
];
const EMPTY: Record<Tab, string> = {
  garments: '还没有可换的衣服。',
  library: '还没有官方素材，稍后再刷新。',
  mine: '还没有上传。点下面的「本地上传」，每张图确认后才会上传。',
};

const tab = ref<Tab>('library');
const category = ref('all');
const uploading = ref<'garment' | 'character' | null>(null);
const editingId = ref<string | null>(null);
const editingName = ref('');
const savingName = ref(false);
const timeLeft = computed(() => {
  const ms = Math.max(0, me.value?.balanceMs ?? 0);
  return ms > 0 && ms < 60_000 ? `${Math.ceil(ms / 1000)} 秒` : `${Math.floor(ms / 60_000)} 分钟`;
});
const categories = computed(() => [
  { id: 'all', label: '全部' },
  ...PRESET_CATEGORIES.filter((c) => catalogCharacters.value.some((x) => (x.category || 'role') === c.id)),
]);
const shown = computed<{ look: Look; character?: Character | CatalogCharacter; garment?: Garment; official?: boolean }[]>(() => {
  if (tab.value === 'garments') return garments.value.map((g) => ({ look: garmentLook(g), garment: g }));
  if (tab.value === 'mine') return characters.value.map((c) => ({ look: mineLook(c), character: c }));
  if (tab.value === 'library') return catalogCharacters.value
    .filter((c) => category.value === 'all' || (c.category || 'role') === category.value)
    .map((c) => ({ look: officialLook(c), character: c, official: true }));
  return [];
});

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

onMounted(() => { if (__API_BASE__ !== '/avtryon/api') void refresh(); });
</script>

<template>
  <aside class="library" aria-label="素材库">
    <header class="library-head">
      <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
        <path d="m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5" />
      </svg>
      素材库
      <span v-if="api.signedIn.value">{{ shown.length }} 项</span>
    </header>
    <div class="account">
      <LoginDialog v-if="!api.signedIn.value" />
      <template v-else>
        <div class="who">
          <svg class="ui-icon who-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="8" r="4" />
            <path d="M5 20a7 7 0 0 1 14 0" />
          </svg>
          <span :title="me?.name">{{ me?.name ?? '已登录' }}</span>
          <small v-if="me">剩余 {{ timeLeft }}</small>
        </div>
        <button class="link" type="button" @click="signOut">退出登录</button>
      </template>
    </div>
    <div class="tabs" role="tablist" aria-label="素材分类">
      <button v-for="t in TABS" :key="t.id" role="tab" type="button" :aria-selected="tab === t.id" :class="{ on: tab === t.id }" @click="tab = t.id; cancelRename()">
        {{ t.label }}
      </button>
    </div>
    <div v-if="tab === 'library'" class="categories" role="tablist" aria-label="官方素材分类">
      <button v-for="c in categories" :key="c.id" type="button" :class="{ on: category === c.id }" @click="category = c.id">{{ c.label }}</button>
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
              <img :src="(item.look.kind === 'character' && item.look.thumb) || item.look.url" loading="lazy" alt="" />
              <span v-if="chosen?.key === item.look.key" class="look-check" aria-hidden="true">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              </span>
            </span>
            <span class="look-name" :title="item.look.name">{{ item.look.name }}</span>
          </button>
          <button v-if="item.character && !item.official" class="look-remove" type="button" :aria-label="`删除${item.look.name}`" @click="drop(item.character as Character)">删除</button>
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
  min-height: 0;
  padding: 14px 12px;
  border-radius: var(--panel-radius);
  background: var(--bg-panel);
}
.library-head { display: flex; align-items: center; gap: 8px; padding: 0 3px 12px; font-size: 14px; font-weight: 600; }
.library-head span { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--text-muted); }
.library .who span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.library .who small { color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.library .account:has(.who) { order: 1; margin: 8px 0 -5px; padding: 0; border: 0; }
.library .account .link { white-space: nowrap; }
.library .looks:has(.empty-state) { align-content: safe center; }
.library > footer .secondary:hover svg { transform: translateY(-2px); }
.library > footer .secondary:last-child:hover svg { transform: rotate(55deg); }
.library > footer svg { transition: transform 200ms ease; }

.library > .account button,
.library > footer button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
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
  color: var(--text-primary);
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
  position: relative;
  padding: 3px;
  margin-bottom: var(--space-3);
  border-radius: var(--radius-pill);
  background: #151518;
  box-shadow: inset 0 1px 3px #0006;
  border: 1px solid var(--border-subtle);
}

.library .tabs::before {
  content: ''; position: absolute; inset: 3px auto 3px 3px; width: calc((100% - 6px) / 3);
  border-radius: inherit; background: var(--glass-face), #45454b; box-shadow: var(--glass-rim);
  transition: transform 310ms cubic-bezier(.3, 1.12, .4, 1);
}
.library .tabs:has(:nth-child(2).on)::before { transform: translateX(100%); }
.library .tabs:has(:nth-child(3).on)::before { transform: translateX(200%); }
.library .categories { display: flex; flex-wrap: wrap; gap: 4px; margin: -4px 0 8px; }
.library .categories button { padding: 2px 7px; border: 1px solid var(--border-subtle); border-radius: 999px; background: transparent; color: var(--text-muted); font-size: 11px; cursor: pointer; }
.library .categories button.on { border-color: var(--accent); color: var(--accent); }
.library .tabs button {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 4px;
  border: 1px solid transparent;
  border-radius: inherit;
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
  color: var(--text-primary);
  font-weight: 600;
}

.library .looks {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  grid-auto-rows: max-content;
  align-content: start;
  align-items: start;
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
  padding: 12px;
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
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}

.library .look:hover {
  border-color: var(--border-strong);
}

.library .look.on {
  border-color: var(--highlight);
  box-shadow: 0 0 0 1px var(--highlight);
}

.library .look-pick {
  display: block;
  position: relative;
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
  transition: transform 300ms ease;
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
  background: var(--highlight);
  color: var(--primary-text);
  animation: select-look 220ms ease-out;
}
@keyframes select-look {
  from { opacity: 0; transform: scale(0.6); }
  65% { transform: scale(1.1); }
}
.library .look-check svg { width: 13px; height: 13px; }
.library .look-name {
  position: absolute; inset: auto 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 26px 9px 8px; color: white; background: linear-gradient(transparent, #000c); text-shadow: 0 1px 4px #000;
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
  padding: 8px 4px;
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
