<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { api, ApiError, messageOf, type Character, type Statement } from './api';

// Compliance section 6: every picture is confirmed on its own before upload. Picking another file clears the tick; the
// upload carries the statement version that was shown, and services/api records the confirmation before uploading.

const emit = defineEmits<{ close: []; uploaded: [character: Character] }>();
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const statement = ref<Statement | null>(null);
const file = ref<File | null>(null);
const preview = ref('');
const confirmed = ref(false);
const busy = ref(false);
const problem = ref('');

async function loadStatement(): Promise<void> {
  try {
    statement.value = await api.statement();
  } catch (error) {
    problem.value = messageOf(error);
  }
}

function clearPreview(): void {
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = '';
}

function pick(event: Event): void {
  const picked = (event.target as HTMLInputElement).files?.[0] ?? null;
  confirmed.value = false;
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
}

async function upload(): Promise<void> {
  if (!file.value || !confirmed.value || !statement.value || busy.value) return;
  busy.value = true;
  problem.value = '';
  try {
    const character = await api.uploadCharacter(file.value, statement.value.version);
    emit('uploaded', character);
    emit('close');
  } catch (error) {
    problem.value = messageOf(error);
    if (error instanceof ApiError && error.code === 'STATEMENT_CHANGED') {
      confirmed.value = false;
      await loadStatement();
    }
  } finally {
    busy.value = false;
  }
}

onMounted(loadStatement);
onUnmounted(clearPreview);
</script>

<template>
  <div class="backdrop" @click.self="emit('close')">
    <section class="upload" role="dialog" aria-modal="true" aria-labelledby="upload-title">
      <div class="upload-head">
        <div class="upload-title-row">
          <span class="upload-badge" aria-hidden="true">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 16V4" />
              <path d="m7 9 5-5 5 5" />
              <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
          </span>
          <h2 id="upload-title">上传人物图</h2>
        </div>
        <p class="muted">上传后可以把摄像头里的你实时换成图里的人，画面会一直带「AI 合成」标识。每张图都要单独确认。</p>
      </div>
      <div class="upload-body">
        <label class="file">
          <span class="file-hint" aria-hidden="true">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="9" cy="10" r="1.5" />
              <path d="m21 16-5-5-4 4-2-2-7 7" />
            </svg>
            <span>选择正面清晰的人物图（JPG / PNG / WebP，不超过 5MB）</span>
          </span>
          <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择人物图" @change="pick" />
        </label>
        <div v-if="preview" class="picked-wrap">
          <img class="picked" :src="preview" alt="选中的人物图" />
        </div>
        <label v-if="file && statement" class="confirm" :class="{ checked: confirmed }">
          <span class="confirm-head" aria-hidden="true">
            <svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 2 4 5v6c0 5.5 3.5 9.8 8 11 4.5-1.2 8-5.5 8-11V5l-8-3Z" />
              <path d="M12 8v4" />
              <path d="M12 16h.01" />
            </svg>
            <span>上传前请仔细阅读并确认</span>
          </span>
          <span class="confirm-row">
            <input v-model="confirmed" type="checkbox" />
            <span>{{ statement.text }}</span>
          </span>
        </label>
        <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
      </div>
      <div class="actions">
        <button class="secondary" type="button" @click="emit('close')">取消</button>
        <button class="primary" type="button" :disabled="!file || !confirmed || !statement || busy" @click="upload">
          {{ busy ? '正在上传…' : '确认并上传' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style>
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

.upload .file {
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

.upload .file:hover {
  border-color: var(--accent);
  background: rgba(255, 255, 255, 0.03);
}

.upload .file-hint {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-secondary);
  font-size: 13px;
}

.upload .file-hint .ui-icon {
  color: var(--accent);
}

.upload .file input {
  width: 100%;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
}

.upload .file input::file-selector-button {
  margin-right: var(--space-2);
  padding: 5px 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}

.upload .file input::file-selector-button:hover {
  background: var(--bg-surface-hover);
}

.upload .picked-wrap {
  display: flex;
  justify-content: center;
  padding: var(--space-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-app);
}

.upload .picked {
  display: block;
  max-width: 100%;
  max-height: 240px;
  border-radius: var(--radius-sm);
}

.upload .confirm {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--warning-border);
  border-left: 3px solid var(--warning);
  border-radius: var(--radius-md);
  background: var(--warning-bg);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.6;
  cursor: pointer;
  transition: border-color var(--transition-fast), background var(--transition-fast);
}

.upload .confirm.checked {
  border-color: var(--accent-border);
  border-left-color: var(--accent);
  background: var(--accent-soft);
}

.upload .confirm-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--warning);
}

.upload .confirm.checked .confirm-head {
  color: var(--accent);
}

.upload .confirm-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.upload .confirm-row input {
  margin-top: 4px;
  flex-shrink: 0;
}

.upload .problem {
  margin: 0;
  padding: 9px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 13px;
}

.upload .actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-6);
  border-top: 1px solid var(--border-subtle);
  background: rgba(0, 0, 0, 0.16);
}

.upload button {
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

.upload button.secondary {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
}

.upload button.secondary:hover:not(:disabled) {
  background: var(--bg-surface-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}

.upload button.primary {
  border-color: transparent;
  background: var(--primary-bg);
  color: var(--primary-text);
  font-weight: 600;
}

.upload button.primary:hover:not(:disabled) {
  background: var(--primary-hover);
}

.upload button.primary:disabled,
.upload button:disabled {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  opacity: 0.65;
  cursor: not-allowed;
}
</style>
