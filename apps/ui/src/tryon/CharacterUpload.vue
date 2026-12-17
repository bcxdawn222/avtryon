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
      <h2 id="upload-title">上传人物图</h2>
      <p class="muted">上传后可以把摄像头里的你实时换成图里的人，画面会一直带「AI 合成」标识。每张图都要单独确认。</p>
      <label class="file">
        <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择人物图" @change="pick" />
      </label>
      <img v-if="preview" class="picked" :src="preview" alt="选中的人物图" />
      <label v-if="file && statement" class="confirm">
        <input v-model="confirmed" type="checkbox" />
        <span>{{ statement.text }}</span>
      </label>
      <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
      <div class="actions">
        <button type="button" @click="emit('close')">取消</button>
        <button class="primary" type="button" :disabled="!file || !confirmed || !statement || busy" @click="upload">
          {{ busy ? '正在上传…' : '确认并上传' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style>
.backdrop { position: fixed; inset: 0; z-index: 10; display: flex; align-items: center; justify-content: center; background: rgb(0 0 0 / 0.6); }
.upload { width: min(520px, 92vw); padding: 20px 24px; border: 1px solid #3c4043; border-radius: 10px; background: #16181d; }
.upload h2 { margin: 0 0 6px; font-size: 18px; }
.upload .muted { margin: 0 0 12px; color: #9aa0a6; font-size: 13px; }
.upload .picked { display: block; max-width: 100%; max-height: 260px; margin: 12px auto; border-radius: 8px; }
.upload .confirm { display: flex; gap: 8px; align-items: flex-start; padding: 10px; border: 1px solid #3c4043; border-radius: 8px; background: #1d2026; font-size: 14px; }
.upload .confirm input { margin-top: 4px; }
.upload .problem { color: #f28b82; font-size: 13px; }
.upload .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.upload button { padding: 6px 14px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
.upload button.primary { border-color: #8ab4f8; color: #8ab4f8; }
.upload button:disabled { opacity: 0.5; cursor: default; }
</style>
