import { transaction, type Db } from './db.ts';
import type { SessionBook } from './proxy.ts';

// The session ledger. Time is charged from session creation, beat by beat: each heartbeat charges the time since the
// last one, close charges the rest. A session with no heartbeat for STALE_MS counts as closed at its last beat, so a
// killed window costs at most the time up to its last heartbeat. One live session per account, so paid sessions
// never overlap.

export const STALE_MS = 90_000;

type Row = { account_id: number; state: string; last_beat_at: number | null };

export function sqliteBook(db: Db): SessionBook & { sweep(now: number): void } {
  const row = (ticketId: string) =>
    db.prepare('SELECT account_id, state, last_beat_at FROM session WHERE ticket_id = ?').get(ticketId) as Row | undefined;

  function sweep(now: number): void {
    db.prepare(`UPDATE session SET state = 'closed', closed_at = last_beat_at
      WHERE state = 'open' AND last_beat_at < ?`).run(now - STALE_MS);
    db.prepare(`DELETE FROM session WHERE state = 'claimed' AND claimed_at < ?`).run(now - STALE_MS);
  }

  /** Charges the time since the last beat; returns the balance left. */
  function charge(ticketId: string, now: number): number {
    const r = row(ticketId);
    if (!r || r.state !== 'open' || r.last_beat_at === null) return Infinity;
    const ms = Math.max(0, now - r.last_beat_at);
    db.prepare('UPDATE session SET last_beat_at = ?, charged_ms = charged_ms + ? WHERE ticket_id = ?').run(now, ms, ticketId);
    const left = db.prepare('UPDATE account SET balance_ms = balance_ms - ? WHERE id = ? RETURNING balance_ms')
      .get(ms, r.account_id) as { balance_ms: number };
    return left.balance_ms;
  }

  return {
    sweep,
    claim: (ticket, now) =>
      transaction(db, () => {
        sweep(now);
        const balance = db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(ticket.accountId) as { balance_ms: number } | undefined;
        if (!balance || balance.balance_ms <= 0) return false;
        const live = db.prepare(`SELECT 1 FROM session WHERE account_id = ? AND state IN ('claimed', 'open')`).get(ticket.accountId);
        if (live) return false;
        return db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at) VALUES (?, ?, 'claimed', ?)
          ON CONFLICT (ticket_id) DO NOTHING`).run(ticket.id, ticket.accountId, now).changes === 1;
      }),
    unclaim: (ticket) => void db.prepare(`DELETE FROM session WHERE ticket_id = ? AND state = 'claimed'`).run(ticket.id),
    bind: (ticket, sessionId, modelId, now) =>
      void db.prepare(`UPDATE session SET state = 'open', xmax_session_id = ?, xmax_model_id = ?, started_at = ?, last_beat_at = ?
        WHERE ticket_id = ? AND state = 'claimed'`).run(sessionId, modelId, now, now, ticket.id),
    owns: (ticket, sessionId, modelId) =>
      Boolean(db.prepare(`SELECT 1 FROM session WHERE ticket_id = ? AND xmax_session_id = ? AND state = 'open'
        AND (? IS NULL OR xmax_model_id = ?)`).get(ticket.id, sessionId, modelId ?? null, modelId ?? null)),
    heartbeat: (ticket, _sessionId, now) => ({ exhausted: transaction(db, () => charge(ticket.id, now)) <= 0 }),
    close: (ticket, _sessionId, now) =>
      transaction(db, () => {
        charge(ticket.id, now);
        db.prepare(`UPDATE session SET state = 'closed', closed_at = ? WHERE ticket_id = ? AND state != 'closed'`).run(now, ticket.id);
      }),
  };
}
