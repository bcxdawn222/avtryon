import { transaction, type Db } from './db.ts';
import type { SessionBook } from './proxy.ts';

// The session ledger. Time is charged from session creation, beat by beat: each heartbeat charges the time since the
// last one, close charges the rest. A session with no heartbeat for STALE_MS counts as closed at its last beat, so a
// killed window costs at most the time up to its last heartbeat. One live session per account, so paid sessions
// never overlap.

export const STALE_MS = 90_000;

type Row = { account_id: number; state: string; last_beat_at: number | null };

/** Charges the time since the last beat; returns the balance left. Must run inside a transaction. */
function chargeSession(db: Db, ticketId: string, now: number): number {
  const r = db.prepare('SELECT account_id, state, last_beat_at FROM session WHERE ticket_id = ?').get(ticketId) as Row | undefined;
  if (!r || r.state !== 'open' || r.last_beat_at === null) return Infinity;
  const ms = Math.max(0, now - r.last_beat_at);
  db.prepare('UPDATE session SET last_beat_at = ?, charged_ms = charged_ms + ? WHERE ticket_id = ?').run(now, ms, ticketId);
  const left = db.prepare('UPDATE account SET balance_ms = balance_ms - ? WHERE id = ? RETURNING balance_ms')
    .get(ms, r.account_id) as { balance_ms: number };
  return left.balance_ms;
}

/** Revokes one live session, settling its charged time just like close. */
export function revokeSession(db: Db, ticketId: string, now: number): 'revoked' | 'not_found' | 'already_closed' {
  return transaction(db, () => {
    const r = db.prepare('SELECT state, revoked_at FROM session WHERE ticket_id = ?')
      .get(ticketId) as { state: string; revoked_at: number | null } | undefined;
    if (!r) return 'not_found';
    if (r.state === 'closed' || r.revoked_at !== null) return 'already_closed';
    chargeSession(db, ticketId, now);
    db.prepare(`UPDATE session SET state = 'closed', closed_at = ?, revoked_at = ? WHERE ticket_id = ?`).run(now, now, ticketId);
    return 'revoked';
  });
}

/** Revokes and settles every live session of an account. Must run inside a transaction. */
export function revokeAccountSessions(db: Db, accountId: number, now: number): string[] {
  const rows = db.prepare(`SELECT ticket_id FROM session WHERE account_id = ? AND state IN ('claimed', 'open') AND revoked_at IS NULL`)
    .all(accountId) as { ticket_id: string }[];
  for (const r of rows) {
    chargeSession(db, r.ticket_id, now);
    db.prepare(`UPDATE session SET state = 'closed', closed_at = ?, revoked_at = ? WHERE ticket_id = ?`).run(now, now, r.ticket_id);
  }
  return rows.map((r) => r.ticket_id);
}

export function sqliteBook(db: Db): SessionBook & { sweep(now: number): void } {
  function sweep(now: number): void {
    db.prepare(`UPDATE session SET state = 'closed', closed_at = last_beat_at
      WHERE state = 'open' AND last_beat_at < ?`).run(now - STALE_MS);
    db.prepare(`DELETE FROM session WHERE state = 'claimed' AND claimed_at < ?`).run(now - STALE_MS);
  }

  return {
    sweep,
    claim: (ticket, now) =>
      transaction(db, () => {
        sweep(now);
        const account = db.prepare('SELECT balance_ms, disabled_at FROM account WHERE id = ?')
          .get(ticket.accountId) as { balance_ms: number; disabled_at: number | null } | undefined;
        if (!account || account.disabled_at !== null || account.balance_ms <= 0) return false;
        const live = db.prepare(`SELECT 1 FROM session WHERE account_id = ? AND state IN ('claimed', 'open') AND revoked_at IS NULL`)
          .get(ticket.accountId);
        if (live) return false;
        return db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at) VALUES (?, ?, 'claimed', ?)
          ON CONFLICT (ticket_id) DO NOTHING`).run(ticket.id, ticket.accountId, now).changes === 1;
      }),
    unclaim: (ticket) => void db.prepare(`DELETE FROM session WHERE ticket_id = ? AND state = 'claimed'`).run(ticket.id),
    bind: (ticket, sessionId, modelId, now) =>
      void db.prepare(`UPDATE session SET state = 'open', xmax_session_id = ?, xmax_model_id = ?, started_at = ?, last_beat_at = ?
        WHERE ticket_id = ? AND state = 'claimed'`).run(sessionId, modelId, now, now, ticket.id),
    owns: (ticket, sessionId, modelId) =>
      Boolean(db.prepare(`SELECT 1 FROM session WHERE ticket_id = ? AND xmax_session_id = ? AND state = 'open' AND revoked_at IS NULL
        AND (? IS NULL OR xmax_model_id = ?)`).get(ticket.id, sessionId, modelId ?? null, modelId ?? null)),
    revoked: (ticket, sessionId, modelId) => {
      const r = db.prepare(`SELECT s.state, s.revoked_at, a.disabled_at
        FROM session s JOIN account a ON a.id = s.account_id
        WHERE s.ticket_id = ? AND s.xmax_session_id = ? AND (? IS NULL OR s.xmax_model_id = ?)`)
        .get(ticket.id, sessionId, modelId ?? null, modelId ?? null) as { state: string; revoked_at: number | null; disabled_at: number | null } | undefined;
      if (!r) return false;
      return r.revoked_at !== null || (r.state === 'open' && r.disabled_at !== null);
    },
    heartbeat: (ticket, _sessionId, now) => ({ exhausted: transaction(db, () => chargeSession(db, ticket.id, now)) <= 0 }),
    close: (ticket, _sessionId, now) =>
      transaction(db, () => {
        chargeSession(db, ticket.id, now);
        db.prepare(`UPDATE session SET state = 'closed', closed_at = ? WHERE ticket_id = ? AND state != 'closed'`).run(now, ticket.id);
      }),
  };
}
