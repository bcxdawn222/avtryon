import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { sweepStaleSessions } from '../book.ts';
import type { Db } from '../db.ts';
import { adminFail, type AdminContext, type AuditDetail } from './context.ts';
import type { AuditAction, AuditEntry, Overview, Settings } from './contract.ts';
import { parsePositiveInt } from './manage-accounts.ts';
import {
  computePointsRate, POINTS_FRESH_MS, POINTS_HISTORY_7D_MS, POINTS_WINDOW_24H_MS, samplePoints, type PointsPoint,
} from './points.ts';

const AUDIT_MAX_LIMIT = 500;
const AUDIT_DEFAULT_LIMIT = 200;

const AUDIT_ACTIONS: ReadonlySet<string> = new Set<AuditAction>([
  'admin.setup', 'admin.login', 'admin.login_failed', 'admin.logout', 'admin.password',
  'account.create', 'account.adjust', 'account.update', 'account.reset_invite',
  'session.revoke',
  'garment.create', 'garment.update', 'garment.delete',
  'upload.remove',
]);

const API_VERSION: string = (() => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
  return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
})();

type RawAuditRow = {
  id: number;
  at: number;
  admin_name: string | null;
  action: AuditAction;
  target: string;
  detail: string;
  ip: string;
};

function parseDetail(raw: string): AuditDetail {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as AuditDetail;
  } catch {
    // fallback below
  }
  return {};
}

function listAuditEntries(db: Db, options: { action?: AuditAction; limit: number }): AuditEntry[] {
  const where = options.action ? 'WHERE l.action = ?' : '';
  const params: (string | number)[] = options.action ? [options.action, options.limit] : [options.limit];
  const rows = db.prepare(`SELECT l.id, l.at, u.name AS admin_name, l.action, l.target, l.detail, l.ip
    FROM audit_log l LEFT JOIN admin_user u ON u.id = l.admin_id
    ${where}
    ORDER BY l.at DESC, l.id DESC LIMIT ?`).all(...params) as RawAuditRow[];
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    admin: r.admin_name ?? null,
    action: r.action,
    target: r.target,
    detail: parseDetail(r.detail),
    ip: r.ip,
  }));
}

function hostOf(url: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function startOfLocalDay(nowMs: number): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function registerOverviewRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };

  app.get('/api/admin/overview', guarded, async (): Promise<Overview> => {
    const nowMs = ctx.now();
    sweepStaleSessions(ctx.db, nowMs);
    const latest = ctx.db.prepare('SELECT at, balance FROM points_snapshot ORDER BY at DESC LIMIT 1')
      .get() as PointsPoint | undefined;
    const fresh = latest !== undefined && nowMs - latest.at >= 0 && nowMs - latest.at < POINTS_FRESH_MS;
    const pointsBalance = fresh ? latest.balance : await samplePoints(ctx);
    const pointsHistory = ctx.db.prepare('SELECT at, balance FROM points_snapshot WHERE at >= ? ORDER BY at ASC')
      .all(nowMs - POINTS_HISTORY_7D_MS) as PointsPoint[];
    const last24h = pointsHistory.filter((p) => p.at >= nowMs - POINTS_WINDOW_24H_MS);
    const pointsPerHour = computePointsRate(last24h);
    const hoursLeft = pointsBalance !== null && pointsPerHour !== null && pointsPerHour > 0
      ? pointsBalance / pointsPerHour
      : null;

    const liveSessions = (ctx.db.prepare(`SELECT count(*) AS n FROM session WHERE state IN ('claimed', 'open') AND revoked_at IS NULL`)
      .get() as { n: number }).n;
    const usedTodayMs = (ctx.db.prepare('SELECT COALESCE(SUM(charged_ms), 0) AS total FROM session WHERE COALESCE(started_at, claimed_at) >= ?')
      .get(startOfLocalDay(nowMs)) as { total: number }).total;
    const used7dMs = (ctx.db.prepare('SELECT COALESCE(SUM(charged_ms), 0) AS total FROM session WHERE COALESCE(started_at, claimed_at) >= ?')
      .get(nowMs - POINTS_HISTORY_7D_MS) as { total: number }).total;
    const accounts = ctx.db.prepare(`SELECT count(*) AS total,
      SUM(CASE WHEN disabled_at IS NOT NULL THEN 1 ELSE 0 END) AS disabled FROM account`)
      .get() as { total: number; disabled: number | null };

    return {
      pointsBalance,
      pointsPerHour,
      hoursLeft,
      pointsHistory,
      liveSessions,
      usedTodayMs,
      used7dMs,
      accounts: { total: accounts.total, disabled: accounts.disabled ?? 0 },
      recentAudit: listAuditEntries(ctx.db, { limit: 10 }),
    };
  });

  app.get('/api/admin/audit', guarded, async (req, reply) => {
    const query = req.query as { action?: unknown; limit?: unknown };
    let action: AuditAction | undefined;
    if (query.action !== undefined && query.action !== '') {
      if (typeof query.action !== 'string' || !AUDIT_ACTIONS.has(query.action)) {
        return adminFail(reply, 400, 'BAD_REQUEST', '无效的操作类型');
      }
      action = query.action as AuditAction;
    }
    let limit = AUDIT_DEFAULT_LIMIT;
    if (query.limit !== undefined && query.limit !== '') {
      const parsed = parsePositiveInt(query.limit);
      if (parsed === null) return adminFail(reply, 400, 'BAD_REQUEST', 'limit 必须是正整数');
      limit = Math.min(parsed, AUDIT_MAX_LIMIT);
    }
    return listAuditEntries(ctx.db, { action, limit });
  });

  app.get('/api/admin/settings', guarded, async (): Promise<Settings> => {
    const key = ctx.config.xmax.apiKey;
    return {
      model: ctx.config.xmax.model,
      keyExpireSeconds: ctx.config.xmax.keyExpireSeconds,
      keyPointsLimit: ctx.config.xmax.keyPointsLimit,
      xmaxHost: hostOf(ctx.config.xmax.apiBase),
      xmaxKeyLast4: key ? key.slice(-4) : null,
      version: API_VERSION,
    };
  });
}
