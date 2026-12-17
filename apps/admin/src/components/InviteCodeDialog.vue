<script setup lang="ts">
import { ref, watch } from 'vue';

const props = defineProps<{
  code: string;
  accountName: string;
  title?: string;
}>();

const emit = defineEmits<{
  close: [];
}>();

const copied = ref(false);
const copyError = ref('');

watch(
  () => props.code,
  () => {
    copied.value = false;
    copyError.value = '';
  },
);

async function copyCode(): Promise<void> {
  if (!props.code) return;
  copyError.value = '';
  try {
    await navigator.clipboard.writeText(props.code);
    copied.value = true;
  } catch {
    copyError.value = '浏览器未允许自动复制，请手动选中上方邀请码复制';
  }
}
</script>

<template>
  <div v-if="code" class="dialog-backdrop" role="dialog" aria-modal="true" :aria-label="title || '邀请码'">
    <div class="dialog">
      <h2>{{ title || '邀请码已生成' }}</h2>
      <div class="dialog-body">
        <p class="account-line">账号：<strong>{{ accountName }}</strong></p>
        <div class="alert warn">只显示这一次。关闭弹窗后系统不再保存明文，请立刻复制发给使用者。</div>
        <div class="code-box">
          <code class="mono code-text" data-testid="invite-code">{{ code }}</code>
          <button type="button" class="btn btn-primary btn-sm" @click="copyCode">{{ copied ? '已复制' : '复制' }}</button>
        </div>
        <p v-if="copyError" class="alert" role="alert">{{ copyError }}</p>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" @click="emit('close')">我已保存，关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.account-line {
  margin: 0;
  color: var(--text-secondary);
}

.account-line strong {
  color: var(--text-primary);
}

.code-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
}

.code-text {
  font-size: 14px;
  word-break: break-all;
  user-select: all;
}
</style>
