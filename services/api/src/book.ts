import { resolveCharacter } from './catalog-characters.ts';
import { transaction, type Db } from './db.ts';
import type { SessionBook } from './proxy.ts';
import { appendLedger } from './wallet.ts';

// The session ledger. Time is charged from session creation, beat by beat: each heartbeat charges the time since the
// last one, close charges the rest. A session with no heartbeat for STALE_MS counts as closed at its last beat, so a
// killed window costs at most the time up to its last heartbeat. One live session per account, so paid sessions
// never overlap.

export const STALE_MS = 90_000;

type Row = { account_id: number; state: string; last_beat_at: number | null };

/** Closes open sessions silent for > STALE_MS at their last heartbeat, and drops stale unclaimed rows. */
export function sweepStaleSessions(db: Db, now: number): void {
  db.prepare(`UPDATE session SET state = 'closed', closed_at = last_beat_at
    WHERE state = 'open' AND last_beat_at < ?`).run(now - STALE_MS);
  db.prepare(`UPDATE session SET state = 'closed', closed_at = claimed_at
    WHERE state = 'claimed' AND stop_pending = 1 AND claimed_at < ?`).run(now - STALE_MS);
  db.prepare(`DELETE FROM session WHERE state = 'claimed' AND stop_pending = 0 AND claimed_at < ?`).run(now - STALE_MS);
}

/** Charges the time since the last beat and records a `consume` ledger row; returns the balance left. Must run inside a transaction. */
function chargeSession(db: Db, ticketId: string, now: number, note = '实时生成扣费'): number {
  const r = db.prepare('SELECT account_id, state, last_beat_at FROM session WHERE ticket_id = ?').get(ticketId) as Row | undefined;
  if (!r || r.state !== 'open' || r.last_beat_at === null) return Infinity;
  const account = db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(r.account_id);
  if (typeof account?.balance_ms !== 'number') throw new Error('missing session account');
  const grant = db.prepare('SELECT expires_at FROM rt_grant WHERE ticket_id = ?').get(ticketId);
  const end = typeof grant?.expires_at === 'number' ? Math.min(now, grant.expires_at) : now;
  const ms = Math.min(Math.max(0, account.balance_ms), Math.max(0, end - r.last_beat_at));
  db.prepare('UPDATE session SET last_beat_at = MAX(last_beat_at, ?), charged_ms = charged_ms + ? WHERE ticket_id = ?').run(now, ms, ticketId);
  const left = db.prepare('UPDATE account SET balance_ms = balance_ms - ? WHERE id = ? RETURNING balance_ms')
    .get(ms, r.account_id) as { balance_ms: number };
  if (ms > 0) {
    appendLedger(db, {
      accountId: r.account_id, deltaMs: -ms, kind: 'consume', ref: ticketId, note, now, balanceAfterMs: left.balance_ms,
    });
  }
  return left.balance_ms;
}

/** Revokes one live session, settling its charged time just like close. Sweeps stale sessions first. */
export function revokeSession(db: Db, ticketId: string, now: number): 'revoked' | 'not_found' | 'already_closed' {
  return transaction(db, () => {
    sweepStaleSessions(db, now);
    const r = db.prepare('SELECT state, revoked_at FROM session WHERE ticket_id = ?')
      .get(ticketId) as { state: string; revoked_at: number | null } | undefined;
    if (!r) return 'not_found';
    if (r.state === 'closed' || r.revoked_at !== null) return 'already_closed';
    chargeSession(db, ticketId, now, '强制停止结算');
    db.prepare(`UPDATE session SET state = 'closed', closed_at = ?, revoked_at = ? WHERE ticket_id = ?`).run(now, now, ticketId);
    return 'revoked';
  });
}

/** Revokes and settles every live session of an account. Sweeps stale sessions first. Must run inside a transaction. */
export function revokeAccountSessions(db: Db, accountId: number, now: number, login?: string): string[] {
  sweepStaleSessions(db, now);
  const rows = db.prepare(`SELECT ticket_id FROM session WHERE account_id = ? AND state IN ('claimed', 'open') AND revoked_at IS NULL
    AND (? IS NULL OR ticket_id IN (SELECT ticket_id FROM rt_grant WHERE login_hash = ?))`)
    .all(accountId, login ?? null, login ?? null) as { ticket_id: string }[];
  for (const r of rows) {
    chargeSession(db, r.ticket_id, now, '强制停止结算');
    db.prepare(`UPDATE session SET state = 'closed', closed_at = ?, revoked_at = ? WHERE ticket_id = ?`).run(now, now, r.ticket_id);
  }
  return rows.map((r) => r.ticket_id);
}

/** Subtract unbilled live time without changing the ledger; only heartbeat, close and revocation settle. */
export function canSpend(db: Db, accountId: number, now: number): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM account a WHERE id = ? AND disabled_at IS NULL AND balance_ms >
    COALESCE((SELECT MAX(0, ? - last_beat_at) FROM session WHERE account_id = a.id AND state = 'open'
      AND last_beat_at >= ? AND revoked_at IS NULL), 0)`).get(accountId, now, now - STALE_MS));
}

// One session reserves the account's spendable time. Local settlement does not prove the upstream has stopped.
export function timeReserved(db: Db, accountId: number): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM session WHERE account_id = ? AND
    state IN ('claimed', 'open') LIMIT 1`).get(accountId)) || stopPending(db, accountId);
}

export function stopPending(db: Db, accountId: number): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM session WHERE account_id = ? AND state = 'closed' AND stop_pending = 1`).get(accountId));
}

export function sqliteBook(db: Db): SessionBook & { sweep(now: number): void } {
  const sweep = (now: number) => sweepStaleSessions(db, now);

  return {
    sweep,
    authorize: (ticket, login, now) => {
      const grant = db.prepare(`SELECT g.login_hash, g.web, g.character_id, l.expires_at, a.disabled_at, s.last_beat_at FROM rt_grant g
        LEFT JOIN session s ON s.ticket_id = g.ticket_id
        LEFT JOIN login l ON l.token_hash = g.login_hash AND l.verified = 1 AND l.account_id = ?
        LEFT JOIN account a ON a.id = l.account_id WHERE g.ticket_id = ?`).get(ticket.accountId, ticket.id);
      if (!grant || ((grant.web || login !== undefined) && grant.login_hash !== login)) return 'denied';
      if (grant.disabled_at !== null || typeof grant.expires_at !== 'number' || grant.expires_at <= now || ticket.expiresAt <= now) return 'expired';
      if (ticket.scope === 'character' && !resolveCharacter(db, ticket.accountId, grant.character_id)) return 'expired';
      if (typeof grant.last_beat_at === 'number' && grant.last_beat_at < now - STALE_MS) return 'expired';
      if (!canSpend(db, ticket.accountId, now)) return 'empty';
      return 'ok';
    },
    claim: (ticket, now) =>
      transaction(db, () => {
        sweep(now);
        const account = db.prepare('SELECT balance_ms, disabled_at FROM account WHERE id = ?')
          .get(ticket.accountId) as { balance_ms: number; disabled_at: number | null } | undefined;
        if (!account || account.disabled_at !== null || account.balance_ms <= 0) return false;
        if (timeReserved(db, ticket.accountId)) return false;
        return db.prepare(`INSERT INTO session (ticket_id, account_id, state, claimed_at, stop_pending) VALUES (?, ?, 'claimed', ?, 1)
          ON CONFLICT (ticket_id) DO NOTHING`).run(ticket.id, ticket.accountId, now).changes === 1;
      }),
    unclaim: (ticket) => transaction(db, () => {
      db.prepare(`DELETE FROM session WHERE ticket_id = ? AND state = 'claimed'`).run(ticket.id);
      db.prepare(`UPDATE session SET stop_pending = 0 WHERE ticket_id = ? AND state = 'closed' AND started_at IS NULL`).run(ticket.id);
    }),
    stopped: (ticket, sessionId) => {
      db.prepare(`UPDATE session SET stop_pending = 0 WHERE ticket_id = ? AND state = 'closed'
        AND xmax_session_id = ?`).run(ticket.id, sessionId);
    },
    bind: (ticket, sessionId, modelId, now) =>
      transaction(db, () => {
        const account = db.prepare('SELECT disabled_at FROM account WHERE id = ?')
          .get(ticket.accountId) as { disabled_at: number | null } | undefined;
        if (!account || account.disabled_at !== null) {
          db.prepare(`UPDATE session SET state = 'closed', closed_at = COALESCE(closed_at, ?), revoked_at = COALESCE(revoked_at, ?)
            WHERE ticket_id = ? AND state = 'claimed'`).run(now, now, ticket.id);
          return false;
        }
        return db.prepare(`UPDATE session SET state = 'open', xmax_session_id = ?, xmax_model_id = ?, started_at = ?, last_beat_at = ?
          WHERE ticket_id = ? AND state = 'claimed' AND revoked_at IS NULL`).run(sessionId, modelId, now, now, ticket.id).changes === 1;
      }),
    owns: (ticket, sessionId, modelId) =>
      Boolean(db.prepare(`SELECT 1 FROM session WHERE ticket_id = ? AND xmax_session_id = ? AND state = 'open' AND revoked_at IS NULL
        AND (? IS NULL OR xmax_model_id = ?)`).get(ticket.id, sessionId, modelId ?? null, modelId ?? null)),
    pending: (ticket, sessionId) => Boolean(db.prepare(`SELECT 1 FROM session WHERE ticket_id = ? AND account_id = ?
      AND xmax_session_id = ? AND state = 'closed' AND stop_pending = 1`).get(ticket.id, ticket.accountId, sessionId)),
    revoked: (ticket, sessionId, modelId) => {
      const r = db.prepare(`SELECT s.state, s.revoked_at, a.disabled_at
        FROM session s JOIN account a ON a.id = s.account_id
        WHERE s.ticket_id = ? AND s.xmax_session_id = ? AND (? IS NULL OR s.xmax_model_id = ?)`)
        .get(ticket.id, sessionId, modelId ?? null, modelId ?? null) as { state: string; revoked_at: number | null; disabled_at: number | null } | undefined;
      if (!r) return false;
      return r.revoked_at !== null || (r.state === 'open' && r.disabled_at !== null);
    },
    firstGrace: (ticket, now) => {
      const row = db.prepare(`SELECT started_at FROM session WHERE ticket_id = ? AND state = 'open' AND charged_ms = 0`).get(ticket.id);
      return typeof row?.started_at === 'number' ? Math.max(0, Math.ceil((now - row.started_at) / 1000)) : 0;
    },
    heartbeat: (ticket, _sessionId, now) => ({ exhausted: transaction(db, () => chargeSession(db, ticket.id, now, '会话心跳扣费')) <= 0 }),
    close: (ticket, sessionId, now) =>
      transaction(db, () => {
        sweep(now);
        chargeSession(db, ticket.id, now, '会话结束扣费');
        if (sessionId) db.prepare(`UPDATE session SET xmax_session_id = ? WHERE ticket_id = ? AND xmax_session_id IS NULL`).run(sessionId, ticket.id);
        db.prepare(`UPDATE session SET state = 'closed', closed_at = ? WHERE ticket_id = ? AND state != 'closed'`).run(now, ticket.id);
      }),
  };
}
