import type { Db } from './db.ts';

// Recent try-on sessions for one account (member center). Exposes only started sessions and omits internal ids.

export type UsageSession = {
  readonly startedAt: number;
  readonly chargedMs: number;
  readonly state: 'open' | 'closed';
};

export type Usage = {
  readonly balanceMs: number;
  readonly sessions: UsageSession[];
};

export const MAX_USAGE_SESSIONS = 20;

type Row = { started_at: number; charged_ms: number; state: 'open' | 'closed' };

export function listUsageSessions(db: Db, accountId: number, limit = MAX_USAGE_SESSIONS): UsageSession[] {
  const rows = db.prepare(`SELECT started_at, charged_ms, state FROM session
    WHERE account_id = ? AND started_at IS NOT NULL
    ORDER BY started_at DESC, rowid DESC
    LIMIT ?`).all(accountId, limit) as Row[];
  return rows.map((r) => ({ startedAt: r.started_at, chargedMs: r.charged_ms, state: r.state }));
}
