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
.consent { max-width: 720px; }
.consent h2 { margin: 0 0 4px; font-size: 20px; }
.consent .why { margin: 0 0 16px; color: #9aa0a6; }
.consent ul { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 10px; }
.consent li { padding: 10px 14px; border: 1px solid #3c4043; border-radius: 8px; background: #16181d; }
.consent .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.consent label { cursor: pointer; }
.consent .link { border: 0; background: none; color: #8ab4f8; font: inherit; cursor: pointer; }
.consent .doc { margin-top: 8px; padding-top: 8px; border-top: 1px solid #2a2d33; color: #c4c7c5; font-size: 14px; }
.consent .doc h3 { margin: 0 0 6px; font-size: 15px; }
.consent .doc p { margin: 0 0 6px; }
.consent .accept { padding: 8px 22px; border: 0; border-radius: 6px; background: #8ab4f8; color: #101114; font: inherit; cursor: pointer; }
.consent .accept:disabled { background: #3c4043; color: #9aa0a6; cursor: not-allowed; }
.consent .note { margin: 8px 0 0; color: #9aa0a6; font-size: 13px; }
</style>
