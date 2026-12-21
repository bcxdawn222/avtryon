// Session guard logic: pre-start balance check, periodic low-balance reminders, automatic stop near zero, and
// post-session duration/point estimation. Pure state functions so tests drive everything with a fake clock.

export const BALANCE_REFRESH_MS = 30_000;
export const MIN_START_BALANCE_MS = 60_000;
export const REMIND_10M_MS = 10 * 60_000;
export const REMIND_2M_MS = 2 * 60_000;
export const LOW_BALANCE_STOP_MS = 15_000;
// 2026-12-17 实测估算
export const POINTS_PER_MINUTE = 50;

export const START_BLOCKED_MESSAGE = '剩余时长不足 1 分钟，请先到会员中心查看时长。';
export const REMIND_10M_MESSAGE = '剩余时长不足 10 分钟，注意控制时长或到会员中心查看。';
export const REMIND_2M_MESSAGE = '剩余时长不足 2 分钟，快用完时会自动停止实时生成。';
export const LOW_BALANCE_STOPPED_MESSAGE = '时长快用完了，已停止实时生成' + (__API_BASE__ === '/avtryon/api' ? '，切回原画' : '，显示暂停卡');

export type StartCheckResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string };

export type BalanceSnapshot = {
  readonly balanceMs: number;
  readonly syncedAt: number;
};

export type BalanceReminderLevel = '10m' | '2m';

export type BalanceReminder = {
  readonly level: BalanceReminderLevel;
  readonly message: string;
};

export type BalanceGuardState = {
  readonly snapshot: BalanceSnapshot | null;
  readonly reminded10m: boolean;
  readonly reminded2m: boolean;
  readonly activeReminder: BalanceReminder | null;
  readonly stoppedMessage: string | null;
};

export type BalanceGuardDecision = {
  readonly estimatedBalanceMs: number | null;
  readonly reminder: BalanceReminder | null;
  readonly shouldStop: boolean;
  readonly stopMessage: string | null;
  readonly needsRefresh: boolean;
};

export type SessionUsageSummary = {
  readonly durationMs: number;
  readonly minutes: number;
  readonly seconds: number;
  readonly estimatedPoints: number;
  readonly text: string;
};

export type SessionTimerState = {
  readonly startedAt: number | null;
  readonly connected: boolean;
};

export type TryonStatusKind = 'off' | 'starting' | 'on' | 'failed';

/** Blocks starting live generation when remaining balance is known to be below 1 minute. */
export function checkStartBalance(balanceMs: number | null): StartCheckResult {
  if (balanceMs === null) return { allowed: true };
  if (!Number.isFinite(balanceMs) || balanceMs < MIN_START_BALANCE_MS) {
    return { allowed: false, message: START_BLOCKED_MESSAGE };
  }
  return { allowed: true };
}

/** Estimates current remaining balance by subtracting local elapsed time since the last server refresh. */
export function estimateBalanceMs(snapshot: BalanceSnapshot, now: number): number {
  const elapsed = Math.max(0, now - snapshot.syncedAt);
  return Math.max(0, snapshot.balanceMs - elapsed);
}

export function createBalanceGuardState(): BalanceGuardState {
  return {
    snapshot: null,
    reminded10m: false,
    reminded2m: false,
    activeReminder: null,
    stoppedMessage: null,
  };
}

/** Records a fresh balanceMs from api.me() at monotonic time now (ms). One-shot reminder flags persist per session. */
export function syncBalance(state: BalanceGuardState, balanceMs: number, now: number): BalanceGuardState {
  const safeMs = Number.isFinite(balanceMs) && balanceMs > 0 ? balanceMs : 0;
  return {
    ...state,
    snapshot: { balanceMs: safeMs, syncedAt: now },
  };
}

/** Hides the current non-modal balance reminder without allowing the same threshold to fire again this session. */
export function dismissBalanceReminder(state: BalanceGuardState): BalanceGuardState {
  return { ...state, activeReminder: null };
}

/** Evaluates remaining balance at monotonic time now (ms) and decides whether to remind, refresh, or stop. */
export function stepBalanceGuard(
  state: BalanceGuardState,
  now: number,
): { readonly state: BalanceGuardState; readonly decision: BalanceGuardDecision } {
  if (state.snapshot === null) {
    return {
      state,
      decision: {
        estimatedBalanceMs: null,
        reminder: state.activeReminder,
        shouldStop: false,
        stopMessage: null,
        needsRefresh: true,
      },
    };
  }

  const estimated = estimateBalanceMs(state.snapshot, now);
  const needsRefresh = now - state.snapshot.syncedAt >= BALANCE_REFRESH_MS;

  if (estimated <= LOW_BALANCE_STOP_MS) {
    const next: BalanceGuardState = {
      ...state,
      activeReminder: null,
      stoppedMessage: LOW_BALANCE_STOPPED_MESSAGE,
    };
    return {
      state: next,
      decision: {
        estimatedBalanceMs: estimated,
        reminder: null,
        shouldStop: true,
        stopMessage: LOW_BALANCE_STOPPED_MESSAGE,
        needsRefresh,
      },
    };
  }

  if (estimated < REMIND_2M_MS) {
    if (!state.reminded2m) {
      const reminder: BalanceReminder = { level: '2m', message: REMIND_2M_MESSAGE };
      const next: BalanceGuardState = {
        ...state,
        reminded10m: true,
        reminded2m: true,
        activeReminder: reminder,
      };
      return {
        state: next,
        decision: {
          estimatedBalanceMs: estimated,
          reminder,
          shouldStop: false,
          stopMessage: null,
          needsRefresh,
        },
      };
    }
    return {
      state,
      decision: {
        estimatedBalanceMs: estimated,
        reminder: state.activeReminder,
        shouldStop: false,
        stopMessage: null,
        needsRefresh,
      },
    };
  }

  if (estimated < REMIND_10M_MS) {
    if (!state.reminded10m) {
      const reminder: BalanceReminder = { level: '10m', message: REMIND_10M_MESSAGE };
      const next: BalanceGuardState = {
        ...state,
        reminded10m: true,
        activeReminder: reminder,
      };
      return {
        state: next,
        decision: {
          estimatedBalanceMs: estimated,
          reminder,
          shouldStop: false,
          stopMessage: null,
          needsRefresh,
        },
      };
    }
    return {
      state,
      decision: {
        estimatedBalanceMs: estimated,
        reminder: state.activeReminder,
        shouldStop: false,
        stopMessage: null,
        needsRefresh,
      },
    };
  }

  return {
    state,
    decision: {
      estimatedBalanceMs: estimated,
      reminder: state.activeReminder,
      shouldStop: false,
      stopMessage: null,
      needsRefresh,
    },
  };
}

/** Estimated Xmax points consumed for a session duration (ms): seconds * POINTS_PER_MINUTE / 60. */
export function estimatePoints(durationMs: number): number {
  const safeMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const totalSeconds = Math.round(safeMs / 1000);
  return Math.round((totalSeconds * POINTS_PER_MINUTE) / 60);
}

/** Formats post-session duration and estimated point consumption. */
export function formatSessionUsage(durationMs: number): SessionUsageSummary {
  const safeMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const totalSeconds = Math.round(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const estimatedPoints = Math.round((totalSeconds * POINTS_PER_MINUTE) / 60);
  return {
    durationMs: safeMs,
    minutes,
    seconds,
    estimatedPoints,
    text: `本次实时生成 ${minutes} 分 ${seconds} 秒，约 ${estimatedPoints} 积分（估算）`,
  };
}

export function createSessionTimerState(): SessionTimerState {
  return { startedAt: null, connected: false };
}

/** Tracks continuous live session timing across garment/character switches and emits usage once stopped. */
export function stepSessionTimer(
  state: SessionTimerState,
  statusKind: TryonStatusKind,
  now: number,
): { readonly state: SessionTimerState; readonly summary: SessionUsageSummary | null } {
  if (statusKind === 'starting') {
    return {
      state: { startedAt: state.startedAt ?? now, connected: state.connected },
      summary: null,
    };
  }
  if (statusKind === 'on') {
    return {
      state: { startedAt: state.startedAt ?? now, connected: true },
      summary: null,
    };
  }
  if (state.startedAt !== null && state.connected) {
    return {
      state: createSessionTimerState(),
      summary: formatSessionUsage(now - state.startedAt),
    };
  }
  return { state: createSessionTimerState(), summary: null };
}
