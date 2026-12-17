<script setup lang="ts">
withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    busy?: boolean;
  }>(),
  {
    confirmLabel: '确认',
    danger: true,
    busy: false,
  },
);

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();
</script>

<template>
  <div v-if="open" class="dialog-backdrop" role="dialog" aria-modal="true" :aria-label="title" @click.self="emit('cancel')">
    <div class="dialog">
      <h2>{{ title }}</h2>
      <div class="dialog-body">
        <p class="confirm-text">{{ message }}</p>
      </div>
      <div class="dialog-foot">
        <button type="button" class="btn" :disabled="busy" @click="emit('cancel')">取消</button>
        <button
          type="button"
          class="btn"
          :class="danger ? 'btn-danger' : 'btn-primary'"
          :disabled="busy"
          @click="emit('confirm')"
        >
          {{ busy ? '处理中…' : confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm-text {
  margin: 0;
  color: var(--text-secondary);
  line-height: 1.6;
}
</style>
