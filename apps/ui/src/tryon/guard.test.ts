import { describe, expect, it } from 'vitest';
import {
  BALANCE_REFRESH_MS,
  checkStartBalance,
  createBalanceGuardState,
  createSessionTimerState,
  dismissBalanceReminder,
  estimateBalanceMs,
  estimatePoints,
  formatSessionUsage,
  LOW_BALANCE_STOP_MS,
  LOW_BALANCE_STOPPED_MESSAGE,
  MIN_START_BALANCE_MS,
  POINTS_PER_MINUTE,
  REMIND_2M_MS,
  REMIND_10M_MS,
  START_BLOCKED_MESSAGE,
  stepBalanceGuard,
  stepSessionTimer,
  syncBalance,
} from './guard';

describe('guard', () => {
  it('blocks starting when remaining balance is below 1 minute', () => {
    expect(checkStartBalance(null)).toEqual({ allowed: true });
    expect(checkStartBalance(MIN_START_BALANCE_MS)).toEqual({ allowed: true });
    expect(checkStartBalance(10 * 60_000)).toEqual({ allowed: true });

    expect(checkStartBalance(MIN_START_BALANCE_MS - 1)).toEqual({
      allowed: false,
      message: START_BLOCKED_MESSAGE,
    });
    expect(checkStartBalance(0)).toEqual({
      allowed: false,
      message: START_BLOCKED_MESSAGE,
    });
    expect(checkStartBalance(-5000)).toEqual({
      allowed: false,
      message: START_BLOCKED_MESSAGE,
    });
    expect(START_BLOCKED_MESSAGE).toContain('会员中心');
  });

  it('estimates remaining balance locally between 30-second server refreshes', () => {
    expect(estimateBalanceMs({ balanceMs: 300_000, syncedAt: 1000 }, 1000)).toBe(300_000);
    expect(estimateBalanceMs({ balanceMs: 300_000, syncedAt: 1000 }, 16_000)).toBe(285_000);
    expect(estimateBalanceMs({ balanceMs: 5000, syncedAt: 1000 }, 20_000)).toBe(0);

    let state = syncBalance(createBalanceGuardState(), 900_000, 0);
    const beforeRefresh = stepBalanceGuard(state, BALANCE_REFRESH_MS - 1);
    expect(beforeRefresh.decision.needsRefresh).toBe(false);
    expect(beforeRefresh.decision.estimatedBalanceMs).toBe(900_000 - (BALANCE_REFRESH_MS - 1));

    const atRefresh = stepBalanceGuard(beforeRefresh.state, BALANCE_REFRESH_MS);
    expect(atRefresh.decision.needsRefresh).toBe(true);

    // Server refresh resets the anchor timestamp and balance
    state = syncBalance(atRefresh.state, 865_000, BALANCE_REFRESH_MS);
    const afterRefresh = stepBalanceGuard(state, BALANCE_REFRESH_MS + 10_000);
    expect(afterRefresh.decision.needsRefresh).toBe(false);
    expect(afterRefresh.decision.estimatedBalanceMs).toBe(855_000);
  });

  it('reminds once below 10 min and once below 2 min, then stops at <= 15 s', () => {
    // Start with 12 minutes at t = 0
    const startMs = 12 * 60_000;
    let state = syncBalance(createBalanceGuardState(), startMs, 0);

    // Exactly 10 min remaining: no reminder yet
    const at10m = stepBalanceGuard(state, startMs - REMIND_10M_MS);
    state = at10m.state;
    expect(at10m.decision.reminder).toBeNull();
    expect(at10m.decision.shouldStop).toBe(false);

    // 9m 59s remaining: triggers 10m reminder once
    const below10m = stepBalanceGuard(state, startMs - REMIND_10M_MS + 1000);
    state = below10m.state;
    expect(below10m.decision.reminder?.level).toBe('10m');
    expect(below10m.decision.shouldStop).toBe(false);

    // Dismissing 10m reminder prevents it from reappearing even if server sync jitters slightly
    state = dismissBalanceReminder(state);
    state = syncBalance(state, REMIND_10M_MS + 5000, startMs - REMIND_10M_MS + 2000);
    const dipAgain = stepBalanceGuard(state, startMs - REMIND_10M_MS + 10_000);
    state = dipAgain.state;
    expect(dipAgain.decision.reminder).toBeNull();

    // Sync to 2m 10s remaining at t = 600_000
    state = syncBalance(state, REMIND_2M_MS + 10_000, 600_000);
    const at2m = stepBalanceGuard(state, 610_000);
    state = at2m.state;
    expect(at2m.decision.reminder).toBeNull();

    // 1m 59s remaining: triggers 2m reminder once
    const below2m = stepBalanceGuard(state, 611_000);
    state = below2m.state;
    expect(below2m.decision.reminder?.level).toBe('2m');
    expect(below2m.decision.shouldStop).toBe(false);

    state = dismissBalanceReminder(state);
    const stillBelow2m = stepBalanceGuard(state, 650_000);
    state = stillBelow2m.state;
    expect(stillBelow2m.decision.reminder).toBeNull();

    // 15.001 s remaining: still running
    const justAboveStop = stepBalanceGuard(state, 600_000 + REMIND_2M_MS + 10_000 - LOW_BALANCE_STOP_MS - 1);
    state = justAboveStop.state;
    expect(justAboveStop.decision.shouldStop).toBe(false);

    // Exactly 15.000 s remaining: auto-stop with exact message
    const atStop = stepBalanceGuard(state, 600_000 + REMIND_2M_MS + 10_000 - LOW_BALANCE_STOP_MS);
    expect(atStop.decision.shouldStop).toBe(true);
    expect(atStop.decision.stopMessage).toBe(LOW_BALANCE_STOPPED_MESSAGE);
    expect(atStop.decision.stopMessage).toBe('时长快用完了，已停止实时生成，显示暂停卡');
  });

  it('shows the 2-minute reminder directly when starting below 2 minutes and ignores unknown balance', () => {
    const unknown = stepBalanceGuard(createBalanceGuardState(), 5000);
    expect(unknown.decision.shouldStop).toBe(false);
    expect(unknown.decision.reminder).toBeNull();
    expect(unknown.decision.needsRefresh).toBe(true);

    let state = syncBalance(createBalanceGuardState(), 90_000, 0);
    const first = stepBalanceGuard(state, 0);
    state = first.state;
    expect(first.decision.reminder?.level).toBe('2m');
    expect(state.reminded10m).toBe(true);
    expect(state.reminded2m).toBe(true);
  });

  it('formats session duration and estimated points using POINTS_PER_MINUTE = 50', () => {
    expect(POINTS_PER_MINUTE).toBe(50);
    expect(estimatePoints(0)).toBe(0);
    expect(estimatePoints(-1000)).toBe(0);
    expect(estimatePoints(Number.NaN)).toBe(0);
    expect(estimatePoints(30_000)).toBe(25);
    expect(estimatePoints(60_000)).toBe(50);
    expect(estimatePoints(192_000)).toBe(160);

    const zero = formatSessionUsage(0);
    expect(zero.text).toBe('本次实时生成 0 分 0 秒，约 0 积分（估算）');

    const threeTwelve = formatSessionUsage(192_000);
    expect(threeTwelve).toEqual({
      durationMs: 192_000,
      minutes: 3,
      seconds: 12,
      estimatedPoints: 160,
      text: '本次实时生成 3 分 12 秒，约 160 积分（估算）',
    });
  });

  it('tracks live session duration across character switches and skips failed starts', () => {
    // Normal run with mid-session character switch (on -> starting -> on -> off)
    let timer = createSessionTimerState();
    let res = stepSessionTimer(timer, 'starting', 1000);
    timer = res.state;
    expect(res.summary).toBeNull();

    res = stepSessionTimer(timer, 'on', 3000);
    timer = res.state;
    expect(res.summary).toBeNull();

    // Character switch restarts link without dropping to off
    res = stepSessionTimer(timer, 'starting', 60_000);
    timer = res.state;
    expect(res.summary).toBeNull();

    res = stepSessionTimer(timer, 'on', 62_000);
    timer = res.state;
    expect(res.summary).toBeNull();

    // Stopped at 121_000 -> total 120_000 ms (2m 0s, ~100 points)
    res = stepSessionTimer(timer, 'off', 121_000);
    expect(res.summary?.minutes).toBe(2);
    expect(res.summary?.seconds).toBe(0);
    expect(res.summary?.estimatedPoints).toBe(100);
    expect(res.summary?.text).toBe('本次实时生成 2 分 0 秒，约 100 积分（估算）');

    // Failed before ever reaching 'on' produces no usage summary
    let failedStart = createSessionTimerState();
    failedStart = stepSessionTimer(failedStart, 'starting', 5000).state;
    const failedRes = stepSessionTimer(failedStart, 'failed', 6000);
    expect(failedRes.summary).toBeNull();

    // Dropping after reaching 'on' still reports time used
    let dropped = createSessionTimerState();
    dropped = stepSessionTimer(dropped, 'starting', 10_000).state;
    dropped = stepSessionTimer(dropped, 'on', 12_000).state;
    const droppedRes = stepSessionTimer(dropped, 'failed', 70_000);
    expect(droppedRes.summary?.text).toBe('本次实时生成 1 分 0 秒，约 50 积分（估算）');
  });
});
