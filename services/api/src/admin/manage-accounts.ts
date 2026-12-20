import type { FastifyInstance } from 'fastify';
import { createAccount, resetInvite } from '../accounts.ts';
import { revokeAccountSessions, sweepStaleSessions, timeReserved } from '../book.ts';
import { transaction, type Db } from '../db.ts';
import { adjustInTx } from '../wallet.ts';
import { adminFail, type AdminContext, type AuditDetail } from './context.ts';
import { LIMITS, type AccountRow, type CreatedAccount, type ResetInvite } from './contract.ts';
import { sessionsForAccount } from './manage-sessions.ts';

type RawAccountRow = {
  id: number;
  name: string;
  note: string;
  balance_ms: number;
  created_at: number;
  disabled_at: number | null;
  last_used_at: number | null;
  is_live: number;
  stop_pending: number;
};

const ACCOUNT_SELECT = `SELECT a.id, a.name, a.note, a.balance_ms, a.created_at, a.disabled_at,
  (SELECT MAX(s.started_at) FROM session s WHERE s.account_id = a.id AND s.started_at IS NOT NULL) AS last_used_at,
  EXISTS(SELECT 1 FROM session s WHERE s.account_id = a.id AND s.state IN ('claimed', 'open') AND s.revoked_at IS NULL) AS is_live,
  EXISTS(SELECT 1 FROM session s WHERE s.account_id = a.id AND s.state = 'closed' AND s.stop_pending = 1) AS stop_pending
  FROM account a`;

const toAccountRow = (r: RawAccountRow): AccountRow => ({
  id: r.id,
  name: r.name,
  note: r.note,
  balanceMs: r.balance_ms,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  disabled: r.disabled_at !== null,
  live: r.is_live === 1,
  ...(r.stop_pending && { stopPending: true }),
});

export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parseName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const len = [...trimmed].length;
  return len >= 1 && len <= LIMITS.name ? trimmed : null;
}

function parseNote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return [...trimmed].length <= LIMITS.note ? trimmed : null;
}

function accountRowOf(db: Db, id: number): AccountRow | null {
  const row = db.prepare(`${ACCOUNT_SELECT} WHERE a.id = ?`).get(id) as RawAccountRow | undefined;
  return row ? toAccountRow(row) : null;
}

export function registerAccountRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };

  app.get('/api/admin/accounts', guarded, async (): Promise<AccountRow[]> => {
    sweepStaleSessions(ctx.db, ctx.now());
    const rows = ctx.db.prepare(`${ACCOUNT_SELECT} ORDER BY a.id DESC`).all() as RawAccountRow[];
    return rows.map(toAccountRow);
  });

  app.post('/api/admin/accounts', guarded, async (req, reply): Promise<CreatedAccount | ReturnType<typeof adminFail>> => {
    const body = req.body;
    if (!isPlainObject(body)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    if (!Object.keys(body).every((k) => k === 'name' || k === 'hours' || k === 'note')) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    const name = parseName(body.name);
    if (!name) return adminFail(reply, 400, 'BAD_NAME', `名字需要 1 到 ${LIMITS.name} 个字`);
    const hours = body.hours;
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > LIMITS.hours) {
      return adminFail(reply, 400, 'BAD_HOURS', `时长需大于 0 且不超过 ${LIMITS.hours} 小时`);
    }
    const note = body.note === undefined ? '' : parseNote(body.note);
    if (note === null) return adminFail(reply, 400, 'BAD_NOTE', `备注不能超过 ${LIMITS.note} 个字`);

    const balanceMs = Math.round(hours * 3_600_000);
    if (!balanceMs) return adminFail(reply, 400, 'BAD_HOURS', '初始时长过小');
    const { id, inviteCode } = createAccount(ctx.db, name, balanceMs, ctx.now(), note, accountId => {
      ctx.audit(req, ctx.adminOf(req), 'account.create', String(accountId), { name, hours, note, balanceMs });
    });
    return { account: accountRowOf(ctx.db, id)!, inviteCode };
  });

  app.patch('/api/admin/accounts/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    const body = req.body;
    if (!isPlainObject(body)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const keys = Object.keys(body);
    if (keys.length === 0 || !keys.every((k) => k === 'name' || k === 'note' || k === 'disabled')) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    let name: string | undefined;
    let note: string | undefined;
    let disabled: boolean | undefined;
    if ('name' in body && body.name !== undefined) {
      const parsed = parseName(body.name);
      if (!parsed) return adminFail(reply, 400, 'BAD_NAME', `名字需要 1 到 ${LIMITS.name} 个字`);
      name = parsed;
    }
    if ('note' in body && body.note !== undefined) {
      const parsed = parseNote(body.note);
      if (parsed === null) return adminFail(reply, 400, 'BAD_NOTE', `备注不能超过 ${LIMITS.note} 个字`);
      note = parsed;
    }
    if ('disabled' in body && body.disabled !== undefined) {
      if (typeof body.disabled !== 'boolean') return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
      disabled = body.disabled;
    }
    if (name === undefined && note === undefined && disabled === undefined) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }

    const now = ctx.now();
    const outcome = transaction(ctx.db, () => {
      const cur = ctx.db.prepare('SELECT id, name, note, disabled_at FROM account WHERE id = ?')
        .get(id) as { id: number; name: string; note: string; disabled_at: number | null } | undefined;
      if (!cur) return null;
      const nextName = name ?? cur.name;
      const nextNote = note ?? cur.note;
      const nextDisabledAt = disabled === undefined ? cur.disabled_at : disabled ? (cur.disabled_at ?? now) : null;
      ctx.db.prepare('UPDATE account SET name = ?, note = ?, disabled_at = ? WHERE id = ?')
        .run(nextName, nextNote, nextDisabledAt, id);
      let revokedCount = 0;
      if (disabled === true) {
        ctx.db.prepare('DELETE FROM login WHERE account_id = ?').run(id);
        revokedCount = revokeAccountSessions(ctx.db, id, now).length;
      }
      return { cur, nextName, nextNote, revokedCount };
    });
    if (!outcome) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');

    const detail: Record<string, string | number | boolean | null> = {};
    if (name !== undefined) {
      detail.prevName = outcome.cur.name;
      detail.name = outcome.nextName;
    }
    if (note !== undefined) detail.note = outcome.nextNote;
    if (disabled !== undefined) {
      detail.disabled = disabled;
      if (outcome.revokedCount > 0) detail.revokedSessions = outcome.revokedCount;
    }
    ctx.audit(req, ctx.adminOf(req), 'account.update', String(id), detail as AuditDetail);
    return accountRowOf(ctx.db, id)!;
  });

  app.post('/api/admin/accounts/:id/adjust', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    const body = req.body;
    if (!isPlainObject(body) || !Object.keys(body).every((k) => k === 'hours' || k === 'reason' || k === 'expectedBalanceMs')) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    const hours = body.hours;
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours === 0 || hours < -LIMITS.hours || hours > LIMITS.hours) {
      return adminFail(reply, 400, 'BAD_HOURS', `调整时长需在 -${LIMITS.hours} 到 ${LIMITS.hours} 小时之间且不能为 0`);
    }
    const reason = body.reason === undefined ? '' : parseNote(body.reason);
    if (reason === null) return adminFail(reply, 400, 'BAD_REASON', `原因不能超过 ${LIMITS.note} 个字`);

    const deltaMs = Math.round(hours * 3_600_000);
    if (!deltaMs) return adminFail(reply, 400, 'BAD_HOURS', '调整时长过小');
    const expected = body.expectedBalanceMs;
    if (expected !== undefined && !Number.isSafeInteger(expected)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const result = transaction(ctx.db, () => {
      const account = accountRowOf(ctx.db, id);
      if (!account) return null;
      if (expected !== undefined && expected !== account.balanceMs) return 'changed';
      if (deltaMs < 0 && timeReserved(ctx.db, id)) return 'reserved';
      const change = adjustInTx(ctx.db, id, deltaMs, {
        note: reason || (deltaMs > 0 ? '分配时长' : '收回时长'), ref: 'admin', now: ctx.now(), clampZero: true,
      });
      if (!change) throw new Error('missing adjustment account');
      ctx.audit(req, ctx.adminOf(req), 'account.adjust', String(id), { hours, ...change, reason: reason || null });
      return { ...account, balanceMs: change.afterMs };
    });
    if (!result) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    if (result === 'changed') return adminFail(reply, 409, 'BALANCE_CHANGED', '余额已变化，请刷新后核对');
    if (result === 'reserved') return adminFail(reply, 409, 'TIME_RESERVED', '试穿进行中或关停待确认，暂不能收回时长');
    return result;
  });

  app.post('/api/admin/accounts/:id/reset-invite', guarded, async (req, reply): Promise<ResetInvite | ReturnType<typeof adminFail>> => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    if (ctx.db.prepare('SELECT 1 FROM account_credentials WHERE account_id = ?').get(id)) {
      return adminFail(reply, 409, 'ALREADY_BOUND', '此账号已经绑定，不再使用邀请码');
    }
    const inviteCode = resetInvite(ctx.db, id, ctx.now());
    if (!inviteCode) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    ctx.audit(req, ctx.adminOf(req), 'account.reset_invite', String(id), {});
    return { inviteCode };
  });

  app.get('/api/admin/accounts/:id/sessions', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    const exists = ctx.db.prepare('SELECT 1 FROM account WHERE id = ?').get(id);
    if (!exists) return adminFail(reply, 404, 'NO_SUCH_ACCOUNT', '找不到这个账号');
    sweepStaleSessions(ctx.db, ctx.now());
    return sessionsForAccount(ctx.db, id);
  });
}
