import type { FastifyInstance } from 'fastify';
import { revokeSession, sweepStaleSessions } from '../book.ts';
import type { Db } from '../db.ts';
import { adminFail, type AdminContext } from './context.ts';
import type { SessionList, SessionRow } from './contract.ts';

const RECENT_LIMIT = 200;

type RawSessionRow = {
  ticket_id: string;
  account_id: number;
  account_name: string;
  state: 'claimed' | 'open' | 'closed';
  started_at: number | null;
  last_beat_at: number | null;
  closed_at: number | null;
  charged_ms: number;
  revoked_at: number | null;
};

const SESSION_SELECT = `SELECT s.ticket_id, s.account_id, a.name AS account_name, s.state,
  s.started_at, s.last_beat_at, s.closed_at, s.charged_ms, s.revoked_at
  FROM session s JOIN account a ON a.id = s.account_id`;

const toSessionRow = (r: RawSessionRow): SessionRow => ({
  ticketId: r.ticket_id,
  accountId: r.account_id,
  accountName: r.account_name,
  state: r.state,
  startedAt: r.started_at,
  lastBeatAt: r.last_beat_at,
  closedAt: r.closed_at,
  chargedMs: r.charged_ms,
  revoked: r.revoked_at !== null,
});

export function sessionRowOf(db: Db, ticketId: string): SessionRow | null {
  const row = db.prepare(`${SESSION_SELECT} WHERE s.ticket_id = ?`).get(ticketId) as RawSessionRow | undefined;
  return row ? toSessionRow(row) : null;
}

export function sessionsForAccount(db: Db, accountId: number): SessionRow[] {
  const rows = db.prepare(`${SESSION_SELECT} WHERE s.account_id = ?
    ORDER BY COALESCE(s.started_at, s.claimed_at) DESC, s.rowid DESC LIMIT ?`).all(accountId, RECENT_LIMIT) as RawSessionRow[];
  return rows.map(toSessionRow);
}

export function registerSessionRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };

  app.get('/api/admin/sessions', guarded, async (): Promise<SessionList> => {
    sweepStaleSessions(ctx.db, ctx.now());
    const live = (dbLiveSessions(ctx.db)).map(toSessionRow);
    const recent = (ctx.db.prepare(`${SESSION_SELECT}
      ORDER BY COALESCE(s.started_at, s.claimed_at) DESC, s.rowid DESC LIMIT ?`).all(RECENT_LIMIT) as RawSessionRow[]).map(toSessionRow);
    return { live, recent };
  });

  app.post('/api/admin/sessions/:ticketId/revoke', guarded, async (req, reply) => {
    const ticketId = (req.params as { ticketId: string }).ticketId;
    if (!ticketId || ticketId.length > 128) return adminFail(reply, 404, 'NO_SUCH_SESSION', '找不到这个会话');
    const result = revokeSession(ctx.db, ticketId, ctx.now());
    if (result === 'not_found') return adminFail(reply, 404, 'NO_SUCH_SESSION', '找不到这个会话');
    if (result === 'already_closed') return adminFail(reply, 409, 'SESSION_CLOSED', '这个会话已经结束了');
    const row = sessionRowOf(ctx.db, ticketId)!;
    ctx.audit(req, ctx.adminOf(req), 'session.revoke', ticketId, { accountId: row.accountId, chargedMs: row.chargedMs });
    return row;
  });
}

function dbLiveSessions(db: Db): RawSessionRow[] {
  return db.prepare(`${SESSION_SELECT} WHERE s.state IN ('claimed', 'open') AND s.revoked_at IS NULL
    ORDER BY COALESCE(s.started_at, s.claimed_at) DESC, s.rowid DESC`).all() as RawSessionRow[];
}
