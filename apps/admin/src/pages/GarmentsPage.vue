<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CatalogGarment, GarmentKind } from '../../../../services/api/src/admin/contract';
import { call, messageOf } from '../api';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import { formatTime, garmentKindLabel } from '../format';

const MAX_BYTES = 5 * 1024 * 1024;

const items = ref<CatalogGarment[]>([]);
const loading = ref(true);
const errorText = ref('');

// Upload dialog
const uploadOpen = ref(false);
const uploadName = ref('');
const uploadKind = ref<GarmentKind>('top');
const uploadFile = ref<File | null>(null);
const uploadError = ref('');
const uploading = ref(false);

// Edit dialog
const editTarget = ref<CatalogGarment | null>(null);
const editName = ref('');
const editKind = ref<GarmentKind>('top');
const editSort = ref('0');
const editError = ref('');
const editing = ref(false);

// Confirm dialog (delete or disable)
const confirmState = ref<{ kind: 'delete' | 'disable'; item: CatalogGarment } | null>(null);
const confirmBusy = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    items.value = [...(await call('GET /garments'))];
  } catch (error) {
    errorText.value = messageOf(error);
  } finally {
    loading.value = false;
  }
}

function openUpload(): void {
  uploadName.value = '';
  uploadKind.value = 'top';
  uploadFile.value = null;
  uploadError.value = '';
  uploadOpen.value = true;
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  uploadFile.value = file;
  if (file && !uploadName.value.trim()) {
    uploadName.value = file.name.replace(/\.[^.]+$/, '').slice(0, 30);
  }
}

async function submitUpload(): Promise<void> {
  uploadError.value = '';
  const name = uploadName.value.trim();
  if (!name) {
    uploadError.value = '请填写衣服名称';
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
  uploading.value = true;
  try {
    const created = await call('POST /garments', { name, kind: uploadKind.value }, uploadFile.value);
    items.value = [...items.value, created].sort((a, b) => a.sort - b.sort || a.id - b.id);
    uploadOpen.value = false;
  } catch (error) {
    uploadError.value = messageOf(error);
  } finally {
    uploading.value = false;
  }
}

function openEdit(item: CatalogGarment): void {
  editTarget.value = item;
  editName.value = item.name;
  editKind.value = item.kind;
  editSort.value = String(item.sort);
  editError.value = '';
}

async function submitEdit(): Promise<void> {
  if (!editTarget.value) return;
  editError.value = '';
  const name = editName.value.trim();
  const sort = Number(editSort.value);
  if (!name) {
    editError.value = '名称不能为空';
    return;
  }
  if (!Number.isInteger(sort)) {
    editError.value = '排序必须是整数';
    return;
  }
  editing.value = true;
  try {
    const updated = await call('PATCH /garments/:id', { id: editTarget.value.id }, {
      name,
      kind: editKind.value,
      sort,
    });
    items.value = items.value.map((g) => (g.id === updated.id ? updated : g)).sort((a, b) => a.sort - b.sort || a.id - b.id);
    editTarget.value = null;
  } catch (error) {
    editError.value = messageOf(error);
  } finally {
    editing.value = false;
  }
}

async function enableItem(item: CatalogGarment): Promise<void> {
  errorText.value = '';
  try {
    const updated = await call('PATCH /garments/:id', { id: item.id }, { enabled: true });
    items.value = items.value.map((g) => (g.id === updated.id ? updated : g));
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
      await call('DELETE /garments/:id', { id: item.id });
      items.value = items.value.filter((g) => g.id !== item.id);
    } else {
      const updated = await call('PATCH /garments/:id', { id: item.id }, { enabled: false });
      items.value = items.value.map((g) => (g.id === updated.id ? updated : g));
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
      <h1>衣服库</h1>
      <div class="page-actions">
        <button type="button" class="btn" :disabled="loading" @click="load">{{ loading ? '刷新中…' : '刷新' }}</button>
        <button type="button" class="btn btn-primary" @click="openUpload">上传衣服</button>
      </div>
    </div>

    <div v-if="errorText" class="alert" role="alert">{{ errorText }}</div>
    <div v-if="loading && items.length === 0" class="card state-box">正在加载公共衣服库…</div>
    <div v-else-if="items.length === 0" class="card state-box">公共衣服库为空，点击「上传衣服」添加第一件。</div>

    <div v-else class="garment-grid">
      <article v-for="item in items" :key="item.id" class="card garment-card" :class="{ disabled: !item.enabled }">
        <div class="thumb-wrap">
          <img :src="item.url" :alt="item.name" class="thumb" />
          <span class="badge status-pill" :class="item.enabled ? 'ok' : 'err'">{{ item.enabled ? '已启用' : '已停用' }}</span>
        </div>
        <div class="garment-info">
          <div class="garment-name" :title="item.name">{{ item.name }}</div>
          <div class="garment-meta muted">
            <span>{{ garmentKindLabel(item.kind) }}</span>
            <span class="num">排序 {{ item.sort }}</span>
          </div>
          <div class="subtle num created-at">{{ formatTime(item.createdAt) }}</div>
        </div>
        <div class="garment-actions">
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
    <div v-if="uploadOpen" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="上传衣服" @click.self="uploadOpen = false">
      <div class="dialog">
        <h2>上传公共衣服</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitUpload">
          <div class="field">
            <label for="g-file">衣服图片（JPG / PNG / WebP，不超过 5 MB）</label>
            <input id="g-file" type="file" accept="image/jpeg,image/png,image/webp" @change="onFileChange" />
          </div>
          <div class="field">
            <label for="g-name">名称</label>
            <input id="g-name" v-model="uploadName" class="input" maxlength="40" placeholder="例如：白色真丝衬衫" />
          </div>
          <div class="field">
            <label for="g-kind">类型</label>
            <select id="g-kind" v-model="uploadKind" class="select">
              <option value="top">上衣</option>
              <option value="bottom">下装</option>
              <option value="dress">连衣裙</option>
            </select>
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
    <div v-if="editTarget" class="dialog-backdrop" role="dialog" aria-modal="true" aria-label="编辑衣服" @click.self="editTarget = null">
      <div class="dialog">
        <h2>编辑衣服</h2>
        <form class="dialog-body" novalidate @submit.prevent="submitEdit">
          <div class="field">
            <label for="eg-name">名称</label>
            <input id="eg-name" v-model="editName" class="input" maxlength="40" />
          </div>
          <div class="field">
            <label for="eg-kind">类型</label>
            <select id="eg-kind" v-model="editKind" class="select">
              <option value="top">上衣</option>
              <option value="bottom">下装</option>
              <option value="dress">连衣裙</option>
            </select>
          </div>
          <div class="field">
            <label for="eg-sort">排序（数字越小越靠前）</label>
            <input id="eg-sort" v-model="editSort" class="input num" type="number" step="1" />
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
      :title="confirmState?.kind === 'delete' ? '确认删除衣服' : '确认停用衣服'"
      :message="
        confirmState?.kind === 'delete'
          ? `确定永久删除「${confirmState.item.name}」吗？删除后客户端将无法再选用。`
          : `停用「${confirmState?.item.name ?? ''}」后，客户端列表将不再展示这件衣服。确定停用吗？`
      "
      :confirm-label="confirmState?.kind === 'delete' ? '确认删除' : '确认停用'"
      :busy="confirmBusy"
      @confirm="runConfirm"
      @cancel="confirmState = null"
    />
  </section>
</template>

<style scoped>
.garment-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--space-3);
}

.garment-card {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.garment-card.disabled {
  opacity: 0.72;
}

.thumb-wrap {
  position: relative;
  height: 190px;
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

.garment-info {
  padding: 10px 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.garment-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.garment-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
}

.created-at {
  font-size: 11.5px;
}

.garment-actions {
  display: flex;
  gap: 6px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--border-subtle);
}
</style>
