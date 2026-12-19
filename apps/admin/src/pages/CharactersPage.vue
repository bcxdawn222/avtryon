<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CatalogCharacter } from '../../../../services/api/src/admin/contract';
import { API_BASE, call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { formatBytes, formatTime } from '../format';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_NAME = 40;
const MAX_PROMPT = 2000;
const assetUrl = (url: string): string => url.startsWith('/api/') ? `${API_BASE.replace(/\/admin\/?$/, '')}/${url.slice(5)}` : url;

const items = ref<CatalogCharacter[]>([]);
const loading = ref(true);
const errorText = ref('');

// Upload dialog
const uploadOpen = ref(false);
const uploadName = ref('');
const uploadPrompt = ref('');
const uploadSort = ref('');
const uploadFile = ref<File | null>(null);
const uploadError = ref('');
const uploading = ref(false);

// Edit dialog
const editTarget = ref<CatalogCharacter | null>(null);
const editName = ref('');
const editPrompt = ref('');
const editSort = ref('0');
const editError = ref('');
const editing = ref(false);

const confirmState = ref<{ kind: 'delete' | 'disable'; item: CatalogCharacter } | null>(null);
const confirmBusy = ref(false);

const sortItems = (list: CatalogCharacter[]): CatalogCharacter[] =>
  [...list].sort((a, b) => a.sort - b.sort || a.id - b.id);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    items.value = sortItems([...(await call('GET /characters'))]);
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openUpload(): void {
  uploadName.value = '';
  uploadPrompt.value = '';
  uploadSort.value = '';
  uploadFile.value = null;
  uploadError.value = '';
  uploadOpen.value = true;
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  uploadFile.value = file;
  if (file && !uploadName.value.trim()) {
    uploadName.value = file.name.replace(/\.[^.]+$/, '').slice(0, MAX_NAME);
  }
}

async function submitUpload(): Promise<void> {
  uploadError.value = '';
  const name = uploadName.value.trim();
  const prompt = uploadPrompt.value.trim();
  if (!name || [...name].length > MAX_NAME) {
    uploadError.value = `角色名称需要 1 到 ${MAX_NAME} 个字`;
    return;
  }
  if ([...prompt].length > MAX_PROMPT) {
    uploadError.value = `提示词不能超过 ${MAX_PROMPT} 个字`;
    return;
  }
  if (!uploadFile.value) {
    uploadError.value = '请选择 JPG、PNG 或 WebP 图片';
    return;
  }
  if (uploadFile.value.size > MAX_BYTES) {
    uploadError.value = '图片大小不能超过 5 MB';
    return;
  }
  let sort: number | undefined;
  if (uploadSort.value.trim() !== '') {
    const n = Number(uploadSort.value);
    if (!Number.isInteger(n) || Math.abs(n) > 1_000_000) {
      uploadError.value = '排序必须是整数';
      return;
    }
    sort = n;
  }
  uploading.value = true;
  try {
    const created = await call('POST /characters', { name, prompt, sort }, uploadFile.value);
    items.value = sortItems([...items.value, created]);
    uploadOpen.value = false;
  } catch (error) {
    uploadError.value = messageOf(error);
  } finally {
    uploading.value = false;
  }
}

function openEdit(item: CatalogCharacter): void {
  editTarget.value = item;
  editName.value = item.name;
  editPrompt.value = item.prompt;
  editSort.value = String(item.sort);
  editError.value = '';
}

async function submitEdit(): Promise<void> {
  if (!editTarget.value) return;
  editError.value = '';
  const name = editName.value.trim();
  const prompt = editPrompt.value.trim();
  const sort = Number(editSort.value);
  if (!name || [...name].length > MAX_NAME) {
    editError.value = `角色名称需要 1 到 ${MAX_NAME} 个字`;
    return;
  }
  if ([...prompt].length > MAX_PROMPT) {
    editError.value = `提示词不能超过 ${MAX_PROMPT} 个字`;
    return;
  }
  if (!Number.isInteger(sort) || Math.abs(sort) > 1_000_000) {
    editError.value = '排序必须是整数';
    return;
  }
  editing.value = true;
  try {
    const updated = await call('PATCH /characters/:id', { id: editTarget.value.id }, { name, prompt, sort });
    items.value = sortItems(items.value.map((c) => (c.id === updated.id ? updated : c)));
    editTarget.value = null;
  } catch (error) {
    editError.value = messageOf(error);
  } finally {
    editing.value = false;
  }
}

async function enableItem(item: CatalogCharacter): Promise<void> {
  errorText.value = '';
  try {
    const updated = await call('PATCH /characters/:id', { id: item.id }, { enabled: true });
    items.value = sortItems(items.value.map((c) => (c.id === updated.id ? updated : c)));
  } catch (error) {
    errorText.value = messageOf(error);
  }
}

async function runConfirm(): Promise<void> {
  if (!confirmState.value) return;
  const { kind, item } = confirmState.value;
  confirmBusy.value = true;
  errorText.value = '';
  try {
    if (kind === 'delete') {
      await call('DELETE /characters/:id', { id: item.id });
      items.value = items.value.filter((c) => c.id !== item.id);
    } else {
      const updated = await call('PATCH /characters/:id', { id: item.id }, { enabled: false });
      items.value = sortItems(items.value.map((c) => (c.id === updated.id ? updated : c)));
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
  <section class="stack">
    <div class="page-head">
      <h1>角色库</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
        <button type="button" class="btn btn-primary" @click="openUpload">上传角色</button>
      </div>
    </div>

    <p class="muted page-hint">官方角色会出现在用户端素材库中，用户取票时直接引用；停用或删除后不再可选。</p>
    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div v-if="loading && items.length === 0" class="card state-box">正在加载官方角色库…</div>
    <div v-else-if="items.length === 0" class="card state-box">官方角色库为空，点击「上传角色」添加第一个。</div>

    <div v-else class="character-grid">
      <article v-for="item in items" :key="item.id" class="card character-card" :class="{ disabled: !item.enabled }">
        <div class="thumb-wrap">
              <img :src="assetUrl(item.url)" :alt="item.name" class="thumb" />
          <span class="badge status-pill" :class="item.enabled ? 'ok' : 'err'">{{ item.enabled ? '已启用' : '已停用' }}</span>
        </div>
        <div class="character-info">
          <div class="character-name" :title="item.name">{{ item.name }}</div>
          <div class="character-prompt muted" :title="item.prompt">{{ item.prompt || '（无提示词）' }}</div>
          <div class="character-meta muted">
            <span class="num">{{ item.width }}×{{ item.height }}</span>
            <span class="num">{{ formatBytes(item.bytes) }}</span>
            <span class="num">排序 {{ item.sort }}</span>
          </div>
          <div class="subtle num created-at">{{ formatTime(item.createdAt) }}</div>
        </div>
        <div class="character-actions">
          <button type="button" class="btn btn-sm" @click="openEdit(item)">编辑</button>
          <button
            v-if="item.enabled"
            type="button"
            class="btn btn-sm"
            @click="confirmState = { kind: 'disable', item }"
          >
            停用
          </button>
          <button v-else type="button" class="btn btn-sm" @click="enableItem(item)">启用</button>
          <button type="button" class="btn btn-sm btn-danger" @click="confirmState = { kind: 'delete', item }">删除</button>
        </div>
      </article>
    </div>

    <!-- Upload dialog -->
    <div v-if="uploadOpen" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="上传官方角色" @click.self="uploadOpen = false">
      <div class="dialog">
        <h2>上传官方角色</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitUpload">
          <div class="field">
            <label for="ch-file">角色图片（JPG / PNG / WebP，不超过 5 MB）</label>
            <input id="ch-file" type="file" accept="image/jpeg,image/png,image/webp" @change="onFileChange" />
          </div>
          <div class="field">
            <label for="ch-name">名称（1–40 字）</label>
            <input id="ch-name" v-model="uploadName" class="input" maxlength="40" placeholder="例如：都市女主" />
          </div>
          <div class="field">
            <label for="ch-prompt">提示词（可选，最多 2000 字）</label>
            <textarea id="ch-prompt" v-model="uploadPrompt" class="textarea" rows="4" maxlength="2000" placeholder="例如：保持人物五官与气质，正面棚拍光线" />
          </div>
          <div class="field">
            <label for="ch-sort">排序（可选，数字越小越靠前）</label>
            <input id="ch-sort" v-model="uploadSort" class="input num" type="number" step="1" placeholder="留空自动排在最后" />
          </div>
          <div v-if="uploadError" class="alert" role="alert">{{ uploadError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="uploading" @click="uploadOpen = false">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="uploading">{{ uploading ? '上传中…' : '上传' }}</button>
          </div>
        </form>
      </div>
    </div>

    <!-- Edit dialog -->
    <div v-if="editTarget" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="编辑官方角色" @click.self="editTarget = null">
      <div class="dialog">
        <h2>编辑官方角色</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitEdit">
          <div class="field">
            <label for="ech-name">名称</label>
            <input id="ech-name" v-model="editName" class="input" maxlength="40" />
          </div>
          <div class="field">
            <label for="ech-prompt">提示词</label>
            <textarea id="ech-prompt" v-model="editPrompt" class="textarea" rows="4" maxlength="2000" />
          </div>
          <div class="field">
            <label for="ech-sort">排序（数字越小越靠前）</label>
            <input id="ech-sort" v-model="editSort" class="input num" type="number" step="1" />
          </div>
          <div v-if="editError" class="alert" role="alert">{{ editError }}</div>
          <div class="dialog-foot">
            <button type="button" class="btn" :disabled="editing" @click="editTarget = null">取消</button>
            <button type="submit" class="btn btn-primary" :disabled="editing">{{ editing ? '保存中…' : '保存' }}</button>
          </div>
        </form>
      </div>
    </div>

    <ConfirmDialog
      :open="confirmState !== null"
      :title="confirmState?.kind === 'delete' ? '确认删除官方角色' : '确认停用官方角色'"
      :message="
        confirmState?.kind === 'delete'
          ? `确定永久删除「${confirmState.item.name}」吗？删除后用户端将不再展示这个角色。`
          : `停用「${confirmState?.item.name ?? ''}」后，用户端素材库将不再展示这个角色。确定停用吗？`
      "
      :confirm-label="confirmState?.kind === 'delete' ? '确认删除' : '确认停用'"
      :busy="confirmBusy"
      @confirm="runConfirm"
      @cancel="confirmState = null"
    />
  </section>
</template>

<style scoped>
.page-hint {
  margin: -6px 0 0;
  font-size: 12.5px;
}

.character-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--space-3);
}

.character-card {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.character-card.disabled {
  opacity: 0.72;
}

.thumb-wrap {
  position: relative;
  height: 210px;
  background: var(--bg-surface);
}

.thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.status-pill {
  position: absolute;
  top: 8px;
  right: 8px;
  backdrop-filter: blur(4px);
}

.character-info {
  padding: 10px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.character-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.character-prompt {
  font-size: 12px;
  min-height: 34px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.character-meta {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  font-size: 11.5px;
}

.created-at {
  font-size: 11.5px;
}

.character-actions {
  display: flex;
  gap: 6px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border-subtle);
  margin-top: auto;
}
</style>
