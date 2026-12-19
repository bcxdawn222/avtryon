import type { CameraFailure } from '../camera/camera';
import type { Readout } from '../compositor/compositor';
import type { Look } from '../tryon/look';

// Pure pre-live checks: turn a snapshot of the app's raw state into one row per check so PreliveCheck.vue only
// collects the snapshot and renders the list.

export const HEALTH_TIMEOUT_MS = 2_000;
export const LOW_BALANCE_MS = 10 * 60_000;

export type CheckId = 'camera' | 'service' | 'account' | 'vcam' | 'look' | 'audio';
export type CheckLevel = 'ok' | 'warn' | 'bad' | 'skip';

export type CheckResult = {
  readonly id: CheckId;
  readonly level: CheckLevel;
  readonly text: string;
  readonly fix?: string;
};

export const CHECK_TITLES: Record<CheckId, string> = {
  camera: '摄像头',
  service: '幻映 Live 服务',
  account: '登录和时长',
  vcam: '虚拟摄像头',
  look: '素材',
  audio: '虚拟麦克风',
};

export type CameraSnapshot =
  | { readonly kind: 'off' }
  | { readonly kind: 'opening' }
  | { readonly kind: 'on'; readonly label: string }
  | { readonly kind: 'failed'; readonly reason: CameraFailure }
  | { readonly kind: 'lost'; readonly label: string };

export type ServiceSnapshot =
  | { readonly kind: 'ok' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'bad'; readonly status?: number };

export type AccountSnapshot =
  | { readonly kind: 'signedOut' }
  | { readonly kind: 'ok'; readonly name: string; readonly balanceMs: number }
  | { readonly kind: 'error'; readonly message: string };

export type VcamSnapshot = {
  readonly inHost: boolean;
  readonly sharedWithHost: boolean;
  readonly readout: Readout | null;
};

export type AudioSnapshot = {
  readonly enabled: boolean;
  readonly running: boolean;
  readonly error: string;
  readonly output: string;
};

export type PreliveSnapshot = {
  readonly camera: CameraSnapshot;
  readonly service: ServiceSnapshot;
  readonly account: AccountSnapshot;
  readonly vcam: VcamSnapshot;
  readonly chosen: Pick<Look, 'name'> | null;
  readonly audio?: AudioSnapshot;
};

export type Summary = {
  readonly ready: boolean;
  readonly level: CheckLevel;
  readonly text: string;
};

export function checkCamera(status: CameraSnapshot): CheckResult {
  switch (status.kind) {
    case 'on':
      return {
        id: 'camera',
        level: 'ok',
        text: status.label ? `已打开：${status.label}` : '已打开摄像头',
      };
    case 'opening':
      return {
        id: 'camera',
        level: 'warn',
        text: '正在打开摄像头…',
        fix: '稍等片刻后点「重新检查」。',
      };
    case 'off':
      return {
        id: 'camera',
        level: 'bad',
        text: '摄像头没开',
        fix: '去「画面」页点「打开摄像头」。',
      };
    case 'lost':
      return {
        id: 'camera',
        level: 'bad',
        text: status.label ? `摄像头断开了（${status.label}）` : '摄像头断开了',
        fix: '插好摄像头后，去「画面」页重新点「打开摄像头」。',
      };
    case 'failed':
      return cameraFailureResult(status.reason);
  }
}

function cameraFailureResult(reason: CameraFailure): CheckResult {
  switch (reason) {
    case 'denied':
      return {
        id: 'camera',
        level: 'bad',
        text: '没有拿到摄像头权限',
        fix: '在系统隐私设置里允许访问摄像头，再去「画面」页打开。',
      };
    case 'notFound':
      return {
        id: 'camera',
        level: 'bad',
        text: '没有找到可用的摄像头',
        fix: '插好物理摄像头（avtryon Camera 是输出，不能当输入），再去「画面」页打开。',
      };
    case 'busy':
      return {
        id: 'camera',
        level: 'bad',
        text: '摄像头正被别的软件占用',
        fix: '先关掉占着摄像头的其他软件，再去「画面」页打开。',
      };
    case 'other':
      return {
        id: 'camera',
        level: 'bad',
        text: '摄像头打不开',
        fix: '重插摄像头或重启软件，再去「画面」页打开。',
      };
  }
}

export function checkService(state: ServiceSnapshot): CheckResult {
  if (state.kind === 'ok') {
    return { id: 'service', level: 'ok', text: '幻映 Live 服务连接正常' };
  }
  if (state.kind === 'timeout') {
    return {
      id: 'service',
      level: 'bad',
      text: '连接 幻映 Live 服务超时',
      fix: '检查网络或确认 幻映 Live 服务已启动，稍后点「重新检查」。',
    };
  }
  if (state.status !== undefined) {
    return {
      id: 'service',
      level: 'bad',
      text: `幻映 Live 服务返回异常（${state.status}）`,
      fix: '稍后重试，或联系管理员确认服务状态。',
    };
  }
  return {
    id: 'service',
    level: 'bad',
    text: '连不上 幻映 Live 服务',
    fix: '检查网络连接，确认服务已启动后点「重新检查」。',
  };
}

export function checkAccount(state: AccountSnapshot): CheckResult {
  if (state.kind === 'signedOut') {
    return {
      id: 'account',
      level: 'bad',
      text: '还没登录',
      fix: '在左侧素材栏顶部输入邀请码登录。',
    };
  }
  if (state.kind === 'error') {
    return {
      id: 'account',
      level: 'bad',
      text: `没查到账号时长（${state.message}）`,
      fix: '确认服务正常后点「重新检查」。',
    };
  }
  if (!Number.isFinite(state.balanceMs) || state.balanceMs <= 0) {
    return {
      id: 'account',
      level: 'bad',
      text: `已登录（${state.name}），剩余时长已用完`,
      fix: '找管理员加时长后再开播。',
    };
  }
  if (state.balanceMs < LOW_BALANCE_MS) {
    return {
      id: 'account',
      level: 'warn',
      text: `已登录（${state.name}），剩余 ${formatRemaining(state.balanceMs)}`,
      fix: '剩余时长不足 10 分钟，建议提前找管理员加时长。',
    };
  }
  return {
    id: 'account',
    level: 'ok',
    text: `已登录（${state.name}），剩余 ${formatRemaining(state.balanceMs)}`,
  };
}

export function checkVcam(vcam: VcamSnapshot): CheckResult {
  if (!vcam.inHost) {
    return { id: 'vcam', level: 'skip', text: '只在桌面版里检查' };
  }
  if (!vcam.sharedWithHost) {
    return {
      id: 'vcam',
      level: 'bad',
      text: '还没连上虚拟摄像头通道',
      fix: '重启 幻映 Live 桌面版；如果还不行，确认虚拟摄像头已安装。',
    };
  }
  if (!vcam.readout) {
    return {
      id: 'vcam',
      level: 'warn',
      text: '通道已连上，还没送出画面帧',
      fix: '稍等片刻后点「重新检查」；若一直没帧，重启 幻映 Live 桌面版。',
    };
  }
  const mode = vcam.readout === 'gpu' ? 'GPU 读出' : 'CPU 读出';
  return { id: 'vcam', level: 'ok', text: `avtryon Camera 正在送帧（${mode}）` };
}

export function checkLook(chosen: Pick<Look, 'name'> | null): CheckResult {
  if (chosen) {
    return { id: 'look', level: 'ok', text: `已选：${chosen.name}` };
  }
  return {
    id: 'look',
    level: 'bad',
    text: '还没选素材',
    fix: '在左侧素材栏选一件衣服或人物图（未登录请先登录）。',
  };
}

export function evaluateChecks(snapshot: PreliveSnapshot): CheckResult[] {
  const results: CheckResult[] = [
    checkCamera(snapshot.camera),
    checkService(snapshot.service),
    checkAccount(snapshot.account),
    checkVcam(snapshot.vcam),
    checkLook(snapshot.chosen),
  ];
  if (snapshot.audio) results.push(checkAudio(snapshot.audio));
  return results;
}

export function checkAudio(audio: AudioSnapshot): CheckResult {
  if (!audio.enabled) {
    return { id: 'audio', level: 'warn', text: '虚拟麦克风没开', fix: '去「设置」页开启「音画同步」，输出选 CABLE Input，会议/直播软件里选 CABLE Output 当麦克风。' };
  }
  if (audio.running) {
    return { id: 'audio', level: 'ok', text: audio.output ? `虚拟麦克风运行中 → ${audio.output}` : '虚拟麦克风运行中' };
  }
  return {
    id: 'audio',
    level: audio.error ? 'bad' : 'warn',
    text: audio.error || '虚拟麦克风正在启动',
    fix: audio.error ? '去「设置」页检查麦克风、输出设备（CABLE Input）和音画同步开关。' : undefined,
  };
}

export function summarizeChecks(results: readonly CheckResult[]): Summary {
  const bad = results.filter((r) => r.level === 'bad').length;
  if (bad > 0) return { ready: false, level: 'bad', text: `还有 ${bad} 项未通过，先按提示处理` };
  const warn = results.filter((r) => r.level === 'warn').length;
  if (warn > 0) return { ready: false, level: 'warn', text: `有 ${warn} 项需要注意` };
  const skipped = results.some((r) => r.level === 'skip');
  if (skipped) return { ready: false, level: 'skip', text: '已检查项通过，开播请使用桌面版' };
  return { ready: true, level: 'ok', text: '可以开播了' };
}

/** Calls GET /api/health directly with a 2 s timeout so tryon/api.ts stays untouched. */
export async function probeHealth(
  base: string = __API_BASE__,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  timeoutMs: number = HEALTH_TIMEOUT_MS,
): Promise<ServiceSnapshot> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/health`, { signal: controller.signal });
    if (!res.ok) return { kind: 'bad', status: res.status };
    return { kind: 'ok' };
  } catch {
    return controller.signal.aborted ? { kind: 'timeout' } : { kind: 'bad' };
  } finally {
    clearTimeout(timer);
  }
}

function formatRemaining(ms: number): string {
  if (ms < 60_000) return '不足 1 分钟';
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (hours === 0) return `${minutes} 分钟`;
  return rem === 0 ? `${hours} 小时` : `${hours} 小时 ${rem} 分钟`;
}
