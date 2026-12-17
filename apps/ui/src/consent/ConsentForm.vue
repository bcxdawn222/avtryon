<script setup lang="ts">
import { computed, ref } from 'vue';
import { CONSENT_ITEMS, consent, type ConsentItem } from './consent';
import { CONSENT_VERSION, DOCUMENTS } from './texts';

const ticked = ref<ConsentItem[]>([]);
const reading = ref<ConsentItem | null>(null);
const all = computed(() => CONSENT_ITEMS.every((item) => ticked.value.includes(item)));
const why = computed(() => (consent.state.value.kind === 'needed' ? consent.state.value.why : 'first'));
const intro = {
  first: '第一次使用 avtryon，打开摄像头之前，请先阅读并同意下面三项。',
  version: '协议内容更新了，请重新阅读并同意。',
  revoked: '你已撤回同意，摄像头已关闭。重新同意后才能再次使用。',
} as const;

function toggle(item: ConsentItem): void {
  reading.value = reading.value === item ? null : item;
}
</script>

<template>
  <section class="consent">
    <h2>使用前请阅读并同意</h2>
    <p class="why">{{ intro[why] }}</p>
    <ul>
      <li v-for="item in CONSENT_ITEMS" :key="item">
        <div class="row">
          <label><input v-model="ticked" type="checkbox" :value="item" /> {{ DOCUMENTS[item].checkbox }}</label>
          <button class="link" @click="toggle(item)">{{ reading === item ? '收起' : '查看全文' }}</button>
        </div>
        <div v-if="reading === item" class="doc">
          <h3>{{ DOCUMENTS[item].title }}</h3>
          <p v-for="(text, i) in DOCUMENTS[item].paragraphs" :key="i">{{ text }}</p>
        </div>
      </li>
    </ul>
    <button class="accept" :disabled="!all" @click="consent.accept(ticked)">同意并继续</button>
    <p class="note">不同意就不会打开摄像头。协议版本 {{ CONSENT_VERSION }}</p>
  </section>
</template>

<style>
.consent {
  max-width: 720px;
  padding: var(--space-6);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--bg-panel);
  box-shadow: var(--shadow-panel);
}

.consent h2 {
  margin: 0 0 var(--space-1);
  font-size: 20px;
  font-weight: 600;
  color: var(--text-primary);
}

.consent .why {
  margin: 0 0 var(--space-4);
  color: var(--text-secondary);
  font-size: 14px;
}

.consent ul {
  list-style: none;
  margin: 0 0 var(--space-5);
  padding: 0;
  display: grid;
  gap: var(--space-2);
}

.consent li {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  transition: border-color var(--transition-fast);
}

.consent li:hover {
  border-color: var(--border-default);
}

.consent .row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.consent label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-primary);
  cursor: pointer;
}

.consent .link {
  border: 0;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--accent);
  padding: 2px 6px;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--transition-fast);
}

.consent .link:hover {
  background: var(--accent-soft);
}

.consent .doc {
  margin-top: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
}

.consent .doc h3 {
  margin: 0 0 var(--space-2);
  font-size: 14px;
  color: var(--text-primary);
}

.consent .doc p {
  margin: 0 0 var(--space-2);
}

.consent .doc p:last-child {
  margin-bottom: 0;
}

.consent .accept {
  padding: 10px 24px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--radius-md);
  background: var(--primary-bg);
  color: var(--primary-text);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--primary-shadow);
  transition: background var(--transition-fast), transform var(--transition-fast), opacity var(--transition-fast);
}

.consent .accept:hover:not(:disabled) {
  background: var(--primary-hover);
}

.consent .accept:disabled {
  border-color: var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-muted);
  box-shadow: none;
  cursor: not-allowed;
  transform: none;
}

.consent .note {
  margin: var(--space-3) 0 0;
  color: var(--text-muted);
  font-size: 13px;
}
</style>
