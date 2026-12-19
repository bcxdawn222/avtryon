import { revokeAccountSessions, sweepStaleSessions } from './book.ts';
import { transaction, type Db } from './db.ts';

// User-facing list and bulk closing of the current account's unsettled try-on sessions.

export type AccountSession = {
  /** The Xmax session id when bound (same id used by /api/rt/session/:id), else the ticket id. */
  readonly id: string;
  readonly ticketId: string;
  readonly state: 'claimed' | 'open';
  readonly startedAt: number | null;
  readonly lastHeartbeatAt: number | null;
  readonly chargedMs: number;
  readonly modelId: string | null;
  readonly createdAt: number;
};

type RawRow = {
  ticket_id: string;
  state: 'claimed' | 'open';
  started_at: number | null;
  last_beat_at: number | null;
  charged_ms: number;
  xmax_model_id: string | null;
  xmax_session_id: string | null;
  claimed_at: number;
};

/** Lists the account's live (unsettled) sessions after sweeping stale ones. */
export function listAccountSessions(db: Db, accountId: number, now: number, status?: 'open' | 'claimed'): AccountSession[] {
  sweepStaleSessions(db, now);
  const states = status ? [status] : ['claimed', 'open'];
  const placeholders = states.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT ticket_id, state, started_at, last_beat_at, charged_ms, xmax_model_id, xmax_session_id, claimed_at
    FROM session WHERE account_id = ? AND state IN (${placeholders}) AND revoked_at IS NULL
    ORDER BY COALESCE(started_at, claimed_at) DESC, rowid DESC`).all(accountId, ...states) as RawRow[];
  return rows.map((r) => ({
    id: r.xmax_session_id ?? r.ticket_id,
    ticketId: r.ticket_id,
    state: r.state,
    startedAt: r.started_at,
    lastHeartbeatAt: r.last_beat_at,
    chargedMs: r.charged_ms,
    modelId: r.xmax_model_id,
    createdAt: r.claimed_at,
  }));
}

/** Only recover sessions started by this login, never another device on the account. */
export function closeAccountSessions(db: Db, accountId: number, now: number, login: string): string[] {
  return transaction(db, () => revokeAccountSessions(db, accountId, now, login));
}
