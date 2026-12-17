<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import CharacterUpload from './CharacterUpload.vue';
import { api, type Character } from './api';
import { added, characters, choose, chosen, garments, me, mineLook, problem, refresh, remove, signIn, signOut } from './library';
import { garmentLook, type Look } from './look';

// Left column, after New Live's material library: sign-in, one tab per kind of look, and local upload.

type Tab = 'garments' | 'library' | 'mine';
const TABS: { id: Tab; label: string }[] = [
  { id: 'garments', label: '换衣服' },
  { id: 'library', label: '换角色' },
  { id: 'mine', label: '我上传的' },
];
const EMPTY: Record<Tab, string> = {
  garments: '还没有可换的衣服。',
  library: '素材准备中：原创形象和我们自己生成的虚构人物登记后会放在这里。',
  mine: '还没有上传。点下面的「本地上传」，每张图确认后才会上传。',
};

const tab = ref<Tab>('garments');
const code = ref('');
const uploading = ref(false);
const minutesLeft = computed(() => (me.value ? Math.max(0, Math.floor(me.value.balanceMs / 60_000)) : 0));
const shown = computed<{ look: Look; character?: Character }[]>(() => {
  if (tab.value === 'garments') return garments.value.map((g) => ({ look: garmentLook(g) }));
  if (tab.value === 'mine') return characters.value.map((c) => ({ look: mineLook(c), character: c }));
  return [];
});

async function login(): Promise<void> {
  await signIn(code.value);
  if (api.signedIn.value) code.value = '';
}

function uploaded(c: Character): void {
  added(c);
  tab.value = 'mine';
}

async function drop(c: Character): Promise<void> {
  if (window.confirm('从列表里删掉这张人物图？')) await remove(c);
}

onMounted(refresh);
</script>

<template>
  <aside class="library">
    <div class="account">
      <form v-if="!api.signedIn.value" @submit.prevent="login">
        <input v-model="code" aria-label="邀请码" placeholder="输入邀请码登录" autocomplete="off" />
        <button class="primary" type="submit" :disabled="code.trim().length < 8">登录</button>
      </form>
      <template v-else>
        <span class="who">{{ me ? `${me.name} · 剩余 ${minutesLeft} 分钟` : '已登录' }}</span>
        <button class="link" type="button" @click="signOut">退出登录</button>
      </template>
    </div>
    <div class="tabs" role="tablist" aria-label="素材分类">
      <button v-for="t in TABS" :key="t.id" role="tab" type="button" :aria-selected="tab === t.id" :class="{ on: tab === t.id }" @click="tab = t.id">
        {{ t.label }}
      </button>
    </div>
    <div class="looks" role="tabpanel">
      <p v-if="!api.signedIn.value" class="muted">登录后才能看到素材。</p>
      <template v-else>
        <div v-for="item in shown" :key="item.look.key" class="look" :class="{ on: chosen?.key === item.look.key }">
          <button class="look-pick" type="button" :aria-pressed="chosen?.key === item.look.key" @click="choose(item.look)">
            <img :src="item.look.url" alt="" />
            <span>{{ item.look.name }}</span>
          </button>
          <button v-if="item.character" class="look-remove" type="button" :aria-label="`删除${item.look.name}`" @click="drop(item.character)">删除</button>
        </div>
        <p v-if="shown.length === 0" class="muted">{{ EMPTY[tab] }}</p>
      </template>
    </div>
    <footer>
      <button type="button" :disabled="!api.signedIn.value" @click="uploading = true">本地上传</button>
      <button type="button" :disabled="!api.signedIn.value" @click="refresh">刷新素材</button>
    </footer>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <CharacterUpload v-if="uploading" @close="uploading = false" @uploaded="uploaded" />
  </aside>
</template>

<style>
.library { display: flex; flex-direction: column; min-height: 560px; padding: 12px; border: 1px solid #3c4043; border-radius: 10px; background: #16181d; }
.library button { padding: 6px 12px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; cursor: pointer; }
.library button.primary, .library button.on { border-color: #8ab4f8; color: #8ab4f8; }
.library button:disabled { opacity: 0.5; cursor: default; }
.library button.link { border: 0; background: none; color: #8ab4f8; padding: 0; }
.library .account { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.library .account form { display: flex; gap: 8px; width: 100%; }
.library .account input { flex: 1; min-width: 0; padding: 6px 10px; border: 1px solid #3c4043; border-radius: 6px; background: #1d2026; color: #e6e6e6; font: inherit; }
.library .who { font-size: 14px; }
.library .tabs { display: flex; gap: 6px; margin-bottom: 10px; }
.library .tabs button { flex: 1; padding: 6px 4px; }
.library .looks { flex: 1; display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; align-content: start; overflow-y: auto; }
.library .looks .muted { grid-column: 1 / -1; }
.library .look { position: relative; border: 1px solid transparent; border-radius: 8px; }
.library .look.on { border-color: #8ab4f8; }
.library .look-pick { display: flex; flex-direction: column; gap: 4px; width: 100%; padding: 4px; font-size: 12px; }
.library .look-pick img { width: 100%; aspect-ratio: 3 / 4; object-fit: cover; border-radius: 6px; background: #000; }
.library .look-remove { position: absolute; top: 6px; right: 6px; padding: 0 6px; font-size: 12px; background: rgb(0 0 0 / 0.6); }
.library footer { display: flex; gap: 8px; margin-top: 10px; }
.library footer button { flex: 1; }
.library .muted { color: #9aa0a6; font-size: 13px; }
.library .problem { margin: 8px 0 0; color: #f28b82; font-size: 13px; }
</style>
