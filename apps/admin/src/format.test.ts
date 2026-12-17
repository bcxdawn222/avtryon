import { describe, expect, it } from 'vitest';
import {
  auditActionLabel,
  formatAuditDetail,
  formatDuration,
  formatHours,
  formatTime,
  garmentKindLabel,
  sessionStateLabel,
} from './format';

describe('formatDuration', () => {
  it('formats hours and minutes and clamps negative or invalid values to zero', () => {
    expect(formatDuration(0)).toBe('0 小时 0 分');
    expect(formatDuration(59_999)).toBe('0 小时 0 分');
    expect(formatDuration(60_000)).toBe('0 小时 1 分');
    expect(formatDuration(125 * 60_000)).toBe('2 小时 5 分');
    expect(formatDuration(-60_000)).toBe('0 小时 0 分');
    expect(formatDuration(Number.NaN)).toBe('0 小时 0 分');
  });
});

describe('formatTime', () => {
  it('formats epoch ms in local timezone down to the minute and handles empty values', () => {
    expect(formatTime(null)).toBe('—');
    expect(formatTime(undefined)).toBe('—');
    expect(formatTime(Number.NaN)).toBe('—');

    const local = new Date(2026, 11, 17, 9, 5, 42);
    expect(formatTime(local.getTime())).toBe('2026-12-17 09:05');

    const evening = new Date(2026, 0, 3, 21, 38, 11);
    expect(formatTime(evening.getTime())).toBe('2026-01-03 21:38');
  });
});

describe('formatHours and labels', () => {
  it('formats hour estimates and domain labels', () => {
    expect(formatHours(null)).toBe('—');
    expect(formatHours(2.5)).toBe('2 小时 30 分');
    expect(garmentKindLabel('top')).toBe('上衣');
    expect(garmentKindLabel('bottom')).toBe('下装');
    expect(garmentKindLabel('dress')).toBe('连衣裙');
    expect(auditActionLabel('session.revoke')).toBe('强制停止会话');
    expect(sessionStateLabel({ state: 'open', revoked: false })).toBe('进行中');
    expect(sessionStateLabel({ state: 'open', revoked: true })).toBe('停止中');
    expect(sessionStateLabel({ state: 'closed', revoked: true })).toBe('已强制停止');
    expect(formatAuditDetail({ hours: 5, reason: null, note: '' })).toBe('hours: 5');
    expect(formatAuditDetail({})).toBe('—');
  });
});
