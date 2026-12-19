<script setup lang="ts">
import { ref } from 'vue';
import CodesPanel from './CodesPanel.vue';
import OrdersPanel from './OrdersPanel.vue';
import PlansPanel from './PlansPanel.vue';

type Tab = 'plans' | 'orders' | 'codes';
const tab = ref<Tab>('plans');
const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: 'plans', label: '套餐' },
  { id: 'orders', label: '订单' },
  { id: 'codes', label: '卡密' },
];
</script>

<template>
  <section class="stack">
    <div class="page-head">
      <h1>商城</h1>
    </div>

    <div class="tabs" role="tablist" aria-label="商城管理">
      <button
        v-for="item in TABS"
        :key="item.id"
        type="button"
        role="tab"
        class="tab-btn"
        :class="{ on: tab === item.id }"
        :aria-selected="tab === item.id"
        @click="tab = item.id"
      >
        {{ item.label }}
      </button>
    </div>

    <PlansPanel v-if="tab === 'plans'" />
    <OrdersPanel v-else-if="tab === 'orders'" />
    <CodesPanel v-else />
  </section>
</template>

<style scoped>
.tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--border-subtle);
}

.tab-btn {
  height: 32px;
  padding: 0 14px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.tab-btn:hover {
  color: var(--text-primary);
}

.tab-btn.on {
  color: var(--text-primary);
  border-bottom-color: var(--primary-bg);
  font-weight: 600;
}
</style>
