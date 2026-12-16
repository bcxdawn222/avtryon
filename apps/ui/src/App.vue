<script setup lang="ts">
import { computed, ref } from 'vue';
import AboutPanel from './AboutPanel.vue';
import ConsentForm from './consent/ConsentForm.vue';
import PreviewPanel from './PreviewPanel.vue';
import SettingsPanel from './SettingsPanel.vue';
import { consent } from './consent/consent';
import { inHost } from './host';

const version = __UI_VERSION__;
const where = inHost() ? '已在宿主窗口中运行' : '浏览器预览（没有宿主）';
const tab = ref<'preview' | 'settings' | 'about'>('preview');
const granted = computed(() => consent.state.value.kind === 'granted');
</script>

<template>
  <main>
    <header>
      <h1>avtryon</h1>
      <nav>
        <button :class="{ on: tab === 'preview' }" @click="tab = 'preview'">画面</button>
        <button :class="{ on: tab === 'settings' }" @click="tab = 'settings'">设置</button>
        <button :class="{ on: tab === 'about' }" @click="tab = 'about'">关于</button>
      </nav>
    </header>
    <p class="where">v{{ version }} · {{ where }}</p>
    <ConsentForm v-if="tab === 'preview' && !granted" />
    <!-- v-show keeps the preview mounted while consent holds: the output loop and its canvas run whichever tab is open. -->
    <PreviewPanel v-if="granted" v-show="tab === 'preview'" />
    <SettingsPanel v-if="tab === 'settings'" />
    <AboutPanel v-if="tab === 'about'" />
  </main>
</template>

<style>
body { margin: 0; background: #101114; color: #e6e6e6; font: 15px/1.6 system-ui, 'Microsoft YaHei', sans-serif; }
main { padding: 24px 48px; }
header { display: flex; align-items: center; gap: 24px; }
h1 { margin: 0; font-size: 26px; }
nav { display: flex; gap: 8px; }
nav button { padding: 4px 14px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
nav button.on { border-color: #8ab4f8; color: #8ab4f8; }
.where { margin: 4px 0 16px; color: #8ab4f8; font-size: 13px; }
</style>
