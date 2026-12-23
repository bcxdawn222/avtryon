import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { api } from '../tryon/api';

const DISMISSED_PREFIX = 'avtryon.updateDismissed.';

export interface Release {
  readonly version: string;
  readonly notes: readonly string[];
  readonly sha256: string;
}

// Accept only stable three-part tags, and never let a manifest choose a different server or file.
export function readRelease(data: unknown, current: string, base: string): Release | null {
  if (!data || typeof data !== 'object' || !('version' in data) || typeof data.version !== 'string') {
    throw new Error('Invalid version');
  }
  const version = data.version.replace(/^v/i, '');
  if (!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(version)) throw new Error('Invalid version');
  const installed = current.split('.').map(Number);
  const delta = version.split('.').map((part, i) => Number(part) - installed[i]!).find(d => d !== 0);
  if (!delta || delta < 0) return null;

  const filename = `avtryon-v${version}-win-x64.zip`;
  const url = new URL(`../releases/${filename}`, `${base}/`);
  if (url.protocol !== 'https:' || !('url' in data) || data.url !== url.href ||
      !('sha256' in data) || typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(data.sha256) ||
      !('notes' in data) || !Array.isArray(data.notes) || !data.notes.every(line => typeof line === 'string')) {
    throw new Error('Invalid release manifest');
  }
  return { version, sha256: data.sha256.toLowerCase(), notes: data.notes };
}

export function useUpdates(isBusy: () => boolean) {
  const available = shallowRef<Release | null>(null);
  const dialog = shallowRef<Release | null>(null);
  const notice = shallowRef<Release | null>(null);
  const message = ref('');
  const checking = ref(false);
  let timer: number;
  let pending: Promise<unknown> | undefined;

  const dismissed = new Set<string>();
  let announced: string | undefined;
  let noticeTimer: number | undefined;

  function hideNotice(): void {
    window.clearTimeout(noticeTimer);
    notice.value = null;
  }

  function wasDismissed(version: string): boolean {
    if (dismissed.has(version)) return true;
    try {
      return window.sessionStorage.getItem(`${DISMISSED_PREFIX}${version}`) === '1';
    } catch {
      return false;
    }
  }

  function dismiss(): void {
    const version = (dialog.value ?? notice.value)?.version;
    if (version) {
      dismissed.add(version);
      try {
        window.sessionStorage.setItem(`${DISMISSED_PREFIX}${version}`, '1');
      } catch { /* Storage is optional; Later still works on this page. */ }
    }
    dialog.value = null;
    hideNotice();
  }

  function present(manual: boolean): void {
    const release = available.value;
    if (!release || dialog.value || (!manual && wasDismissed(release.version))) return;
    if (document.hidden || document.querySelector('dialog[open]')) return;
    // Show an in-app notice without taking focus while streaming. The full prompt waits for idle.
    if (!manual && isBusy()) {
      if (announced !== release.version) {
        announced = release.version;
        hideNotice();
        notice.value = release;
        noticeTimer = window.setTimeout(hideNotice, 12_000);
      }
      return;
    }
    hideNotice();
    dialog.value = release;
  }

  async function check(source: 'background' | 'manual' = 'manual'): Promise<void> {
    if (checking.value || dialog.value) return;
    if (pending && source !== 'manual') return;
    if (source === 'manual') {
      checking.value = true;
      message.value = '';
    }
    try {
      pending ??= api.updateInfo();
      const data = await pending;
      if (source !== 'manual' && checking.value) return;
      const release = readRelease(data, __UI_VERSION__, __API_BASE__);
      if (available.value?.version !== release?.version) {
        message.value = '';
        hideNotice();
      }
      available.value = release;
      if (!release) {
        if (source === 'manual') message.value = '当前已是最新版本';
        return;
      }
      present(source === 'manual');
    } catch {
      if (source === 'manual') message.value = '暂时无法检查更新，请稍后重试';
    } finally {
      pending = undefined;
      if (source === 'manual') checking.value = false;
    }
  }

  const poll = () => void check('background');
  const resume = () => {
    if (!pending) present(false);
  };
  watch(isBusy, resume, { flush: 'post' });
  onMounted(() => {
    poll();
    document.addEventListener('visibilitychange', resume);
    document.addEventListener('close', resume, true);
    timer = window.setInterval(poll, 60_000);
    window.addEventListener('online', poll);
  });
  onUnmounted(() => {
    window.clearInterval(timer);
    hideNotice();
    document.removeEventListener('visibilitychange', resume);
    document.removeEventListener('close', resume, true);
    window.removeEventListener('online', poll);
  });
  return { available, dialog, notice, dismiss, checking, message, check };
}
