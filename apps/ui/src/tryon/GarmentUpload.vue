<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { api, messageOf, type Garment, type GarmentKind } from './api';

// Upload one of the user's own garments: picture preview, name (defaulting to the file name), and garment kind.

const emit = defineEmits<{ close: []; uploaded: [garment: Garment] }>();
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_NAME = 30;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const KINDS: { id: GarmentKind; label: string }[] = [
  { id: 'top', label: '上衣' },
  { id: 'bottom', label: '下装' },
  { id: 'dress', label: '连衣裙' },
];

const file = ref<File | null>(null);
const preview = ref('');
const name = ref('');
const kind = ref<GarmentKind>('top');
const busy = ref(false);
const problem = ref('');
let lastAutoName = '';

const trimmedName = computed(() => name.value.trim());
const nameLen = computed(() => [...trimmedName.value].length);
const canSubmit = computed(() => Boolean(file.value) && nameLen.value >= 1 && nameLen.value <= MAX_NAME && !busy.value);

function defaultNameOf(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, '').trim() || filename.trim();
  return [...stem].slice(0, MAX_NAME).join('');
}

function clearPreview(): void {
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
}

function pick(event: Event): void {
  const picked = (event.target as HTMLInputElement).files?.[0] ?? null;
  problem.value = '';
  file.value = null;
  clearPreview();
  if (!picked) return;
  if (!TYPES.includes(picked.type)) {
    problem.value = '只支持 JPG、PNG、WebP 图片';
    return;
  }
  if (picked.size > MAX_BYTES) {
    problem.value = '图片不能超过 5MB';
    return;
  }
  file.value = picked;
  preview.value = URL.createObjectURL(picked);
  const auto = defaultNameOf(picked.name);
  if (!name.value.trim() || name.value === lastAutoName) {
    name.value = auto;
    lastAutoName = auto;
  }
}

async function upload(): Promise<void> {
  if (!file.value || !canSubmit.value) return;
  busy.value = true;
  problem.value = '';
  try {
    const garment = await api.uploadGarment(file.value, trimmedName.value, kind.value);
    emit('uploaded', garment);
    emit('close');
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    busy.value = false;
  }
}

onUnmounted(clearPreview);
</script>

<template>
  <div class="backdrop" @click.self="emit('close')">
    <section class="upload" role="dialog" aria-modal="true" aria-labelledby="garment-upload-title">
      <div class="upload-head">
        <div class="upload-title-row">
          <span class="upload-badge" aria-hidden="true">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 16V4" />
              <path d="m7 9 5-5 5 5" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
          </span>
          <h2 id="garment-upload-title">上传衣服</h2>
        </div>
        <p class="muted">上传你自己的衣服图，选好类型就能像默认衣服一样实时试穿。</p>
      </div>
      <div class="upload-body">
        <label class="file">
          <span class="file-hint" aria-hidden="true">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="9" cy="10" r="1.5" />
              <path d="m21 16-5-5-4 4-2-2-7 7" />
            </svg>
            <span>选择清晰的衣服图（JPG / PNG / WebP，不超过 5MB）</span>
          </span>
          <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择衣服图" @change="pick" />
        </label>
        <div v-if="preview" class="picked-wrap">
          <img class="picked" :src="preview" alt="选中的衣服图" />
        </div>
        <label class="field">
          <span class="field-label">衣服名字</span>
          <input v-model="name" type="text" maxlength="30" placeholder="给这件衣服起个名字（1 到 30 字）" autocomplete="off" />
        </label>
        <div class="field">
          <span class="field-label" id="garment-kind-label">衣服类型</span>
          <div class="kinds" role="radiogroup" aria-labelledby="garment-kind-label">
            <button
              v-for="k in KINDS"
              :key="k.id"
              type="button"
              role="radio"
              :aria-checked="kind === k.id"
              :class="{ on: kind === k.id }"
              @click="kind = k.id"
            >
              {{ k.label }}
            </button>
          </div>
        </div>
        <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
      </div>
      <div class="actions">
        <button class="secondary" type="button" @click="emit('close')">取消</button>
        <button class="primary" type="button" :disabled="!canSubmit" @click="upload">
          {{ busy ? '正在上传…' : '上传衣服' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  background: var(--bg-backdrop);
  backdrop-filter: blur(6px);
}

.upload {
  width: min(520px, 100%);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  box-shadow: var(--shadow-dialog);
  overflow: hidden;
}

.upload-head {
  padding: var(--space-5) var(--space-6) var(--space-4);
  border-bottom: 1px solid var(--border-subtle);
}

.upload-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.upload-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent);
}

.upload h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}

.upload .muted {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.55;
}

.upload-body {
  padding: var(--space-4) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  overflow-y: auto;
}

.file {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-app);
  cursor: pointer;
  transition: border-color var(--transition-fast), background var(--transition-fast);
}

.file:hover {
  border-color: var(--accent);
  background: rgba(255, 255, 255, 0.03);
}

.file-hint {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-secondary);
  font-size: 13px;
}

.file-hint .ui-icon {
  color: var(--accent);
}

.file input {
  width: 100%;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
}

.file input::file-selector-button {
  margin-right: var(--space-2);
  padding: 5px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}

.file input::file-selector-button:hover {
  background: var(--bg-surface-hover);
}

.picked-wrap {
  display: flex;
  justify-content: center;
  padding: var(--space-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-app);
}

.picked {
  display: block;
  max-width: 100%;
  max-height: 220px;
  border-radius: var(--radius-sm);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.field input {
  width: 100%;
  padding: 8px 11px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-app);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  transition: border-color var(--transition-fast);
}

.field input::placeholder {
  color: var(--text-muted);
}

.field input:hover {
  border-color: var(--border-strong);
}

.field input:focus {
  border-color: var(--accent);
}

.kinds {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-app);
}

.kinds button {
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius-md) - 3px);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}

.kinds button:hover:not(.on) {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary);
}

.kinds button.on {
  border-color: var(--border-default);
  background: var(--bg-surface-active);
  color: var(--text-primary);
  font-weight: 600;
}

.problem {
  margin: 0;
  padding: 9px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 13px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-6);
  border-top: 1px solid var(--border-subtle);
  background: rgba(0, 0, 0, 0.16);
}

.actions button {
  padding: 8px 18px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), opacity var(--transition-fast);
}

.actions button.secondary {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
}

.actions button.secondary:hover:not(:disabled) {
  background: var(--bg-surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.actions button.primary {
  border-color: transparent;
  background: var(--primary-bg);
  color: var(--primary-text);
  font-weight: 600;
}

.actions button.primary:hover:not(:disabled) {
  background: var(--primary-hover);
}

.actions button:disabled {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  opacity: 0.65;
  cursor: not-allowed;
}
</style>
