import type { FastifyInstance } from 'fastify';
import {
  createRedeemCodes, listRedeemCodes, MAX_BATCH_LENGTH, MAX_CODE_COUNT, redeemCodeRow, voidRedeemCode,
  type RedeemCodeStatus,
} from '../codes.ts';
import { confirmOrder, listAdminOrders, type OrderStatus } from '../orders.ts';
import { toPlan, planRow, PLAN_SELECT, type RawPlanRow } from '../plans.ts';
import { adminFail, type AdminContext } from './context.ts';
import { LIMITS } from './contract.ts';
import { isPlainObject, parsePositiveInt } from './manage-accounts.ts';

// Admin routes for plans, orders and redeem codes.

const MAX_LIST = 500;
const SORT_BOUND = 1_000_000;
const MAX_PRICE_CENTS = 100_000_000;
const MAX_DURATION_MS = 10 * 365 * 86_400_000;
const MAX_LEVEL = 1000;
const MAX_DURATION_DAYS = 3650;
const MAX_PLAN_NAME = 40;
const MAX_NOTE = LIMITS.note;

const fail = adminFail;

function parseText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return [...trimmed].length <= max ? trimmed : null;
}

function parseId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  return parsePositiveInt(value);
}

function parseBoundedInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

export function registerCommerceRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };

  // ---- redeem codes ------------------------------------------------------------------------------------------------

  app.post('/api/admin/codes', guarded, async (req, reply) => {
    const body = req.body;
    if (!isPlainObject(body)) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const allowed = ['amount_ms', 'minutes', 'hours', 'count', 'batch', 'note'];
    if (!Object.keys(body).every((k) => allowed.includes(k))) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');

    const sources = [body.amount_ms, body.minutes, body.hours].filter((v) => v !== undefined).length;
    if (sources !== 1) return fail(reply, 400, 'BAD_AMOUNT', '时长参数需要且只能填一个：amount_ms、minutes 或 hours');
    let amountMs = 0;
    if (body.amount_ms !== undefined) {
      const parsed = parseBoundedInt(body.amount_ms, 1, MAX_DURATION_MS);
      if (parsed === null) return fail(reply, 400, 'BAD_AMOUNT', 'amount_ms 需要是正整数毫秒');
      amountMs = parsed;
    } else if (body.minutes !== undefined) {
      if (typeof body.minutes !== 'number' || !Number.isFinite(body.minutes) || body.minutes <= 0) {
        return fail(reply, 400, 'BAD_AMOUNT', 'minutes 需要是大于 0 的数字');
      }
      amountMs = Math.round(body.minutes * 60_000);
    } else {
      if (typeof body.hours !== 'number' || !Number.isFinite(body.hours) || body.hours <= 0) {
        return fail(reply, 400, 'BAD_AMOUNT', 'hours 需要是大于 0 的数字');
      }
      amountMs = Math.round(body.hours * 3_600_000);
    }
    if (!Number.isSafeInteger(amountMs) || amountMs <= 0 || amountMs > MAX_DURATION_MS) {
      return fail(reply, 400, 'BAD_AMOUNT', '时长超出范围');
    }
    const count = body.count === undefined ? 1 : parseBoundedInt(body.count, 1, MAX_CODE_COUNT);
    if (count === null) return fail(reply, 400, 'BAD_COUNT', `count 需要是 1 到 ${MAX_CODE_COUNT} 的整数`);
    const batch = body.batch === undefined ? '' : parseText(body.batch, MAX_BATCH_LENGTH);
    if (batch === null) return fail(reply, 400, 'BAD_BATCH', `批次不能超过 ${MAX_BATCH_LENGTH} 个字`);
    const note = body.note === undefined ? '' : parseText(body.note, MAX_NOTE);
    if (note === null) return fail(reply, 400, 'BAD_NOTE', `备注不能超过 ${MAX_NOTE} 个字`);

    const created = createRedeemCodes(ctx.db, { amountMs, count, batch, note, now: ctx.now() });
    ctx.audit(req, ctx.adminOf(req), 'code.create', created.batch, { batch: created.batch, count, amountMs, note });
    return created;
  });

  app.get('/api/admin/codes', guarded, async (req, reply) => {
    const query = req.query as { status?: unknown; batch?: unknown; limit?: unknown };
    let status: RedeemCodeStatus | undefined;
    if (query.status !== undefined && query.status !== '') {
      if (query.status !== 'unused' && query.status !== 'redeemed' && query.status !== 'void') {
        return fail(reply, 400, 'BAD_REQUEST', '状态只能是 unused、redeemed 或 void');
      }
      status = query.status;
    }
    let batch: string | undefined;
    if (query.batch !== undefined && query.batch !== '') {
      if (typeof query.batch !== 'string' || query.batch.length > MAX_BATCH_LENGTH) return fail(reply, 400, 'BAD_REQUEST', '批次不正确');
      batch = query.batch;
    }
    let limit = MAX_LIST;
    if (query.limit !== undefined && query.limit !== '') {
      const parsed = parsePositiveInt(query.limit);
      if (parsed === null) return fail(reply, 400, 'BAD_REQUEST', 'limit 必须是正整数');
      limit = Math.min(parsed, MAX_LIST);
    }
    return listRedeemCodes(ctx.db, { status, batch, limit });
  });

  app.post('/api/admin/codes/void', guarded, async (req, reply) => {
    const body = req.body;
    if (!isPlainObject(body) || !Object.keys(body).every((k) => k === 'id')) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const id = parseId(body.id);
    if (id === null) return fail(reply, 400, 'BAD_REQUEST', 'id 不正确');
    const outcome = voidRedeemCode(ctx.db, id, ctx.now());
    if (outcome === 'not_found') return fail(reply, 404, 'NO_SUCH_CODE', '找不到这张卡密');
    if (outcome === 'redeemed') return fail(reply, 409, 'CODE_REDEEMED', '卡密已被使用，无法作废');
    if (outcome === 'already_void') return fail(reply, 409, 'CODE_VOID', '卡密已经作废');
    const row = redeemCodeRow(ctx.db, id)!;
    ctx.audit(req, ctx.adminOf(req), 'code.void', String(id), { batch: row.batch, amountMs: row.amountMs });
    return row;
  });

  // ---- plans -------------------------------------------------------------------------------------------------------

  const nextPlanSort = () => (ctx.db.prepare('SELECT COALESCE(MAX(sort) + 1, 0) AS next FROM plan WHERE removed_at IS NULL')
    .get() as { next: number }).next;

  app.get('/api/admin/plans', guarded, async () => {
    return (ctx.db.prepare(`${PLAN_SELECT} WHERE removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as RawPlanRow[]).map(toPlan);
  });

  app.post('/api/admin/plans', guarded, async (req, reply) => {
    const body = req.body;
    if (!isPlainObject(body)) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const allowed = ['name', 'priceCents', 'baseMs', 'bonusMs', 'level', 'durationDays', 'sort', 'enabled'];
    if (!Object.keys(body).every((k) => allowed.includes(k))) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const name = typeof body.name === 'string' ? parseText(body.name, MAX_PLAN_NAME) : null;
    if (!name) return fail(reply, 400, 'BAD_PLAN_NAME', `套餐名称需要 1 到 ${MAX_PLAN_NAME} 个字`);
    const priceCents = parseBoundedInt(body.priceCents, 0, MAX_PRICE_CENTS);
    if (priceCents === null) return fail(reply, 400, 'BAD_PRICE', '价格需要是非负整数分');
    const baseMs = parseBoundedInt(body.baseMs, 0, MAX_DURATION_MS);
    if (baseMs === null) return fail(reply, 400, 'BAD_DURATION', '基础时长需要是非负整数毫秒');
    const bonusMs = body.bonusMs === undefined ? 0 : parseBoundedInt(body.bonusMs, 0, MAX_DURATION_MS);
    if (bonusMs === null) return fail(reply, 400, 'BAD_DURATION', '赠送时长需要是非负整数毫秒');
    if (baseMs + bonusMs <= 0 || baseMs + bonusMs > MAX_DURATION_MS) return fail(reply, 400, 'BAD_DURATION', '套餐总时长超出范围');
    const level = body.level === undefined ? 0 : parseBoundedInt(body.level, 0, MAX_LEVEL);
    if (level === null) return fail(reply, 400, 'BAD_LEVEL', `等级需要是 0 到 ${MAX_LEVEL} 的整数`);
    const durationDays = body.durationDays === undefined ? 0 : parseBoundedInt(body.durationDays, 0, MAX_DURATION_DAYS);
    if (durationDays === null) return fail(reply, 400, 'BAD_DURATION_DAYS', `有效天数需要是 0 到 ${MAX_DURATION_DAYS} 的整数`);
    const sort = body.sort === undefined ? nextPlanSort() : parseBoundedInt(body.sort, -SORT_BOUND, SORT_BOUND);
    if (sort === null) return fail(reply, 400, 'BAD_SORT', '排序必须是整数');
    let enabled = true;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
      enabled = body.enabled;
    }
    const createdAt = ctx.now();
    const row = ctx.db.prepare(`INSERT INTO plan (name, price_cents, base_ms, bonus_ms, level, duration_days, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, name, price_cents, base_ms, bonus_ms, level, duration_days, sort, enabled, created_at`)
      .get(name, priceCents, baseMs, bonusMs, level, durationDays, sort, enabled ? 1 : 0, createdAt) as RawPlanRow;
    ctx.audit(req, ctx.adminOf(req), 'plan.create', String(row.id), { name, priceCents, baseMs, bonusMs, level, durationDays, sort, enabled });
    return toPlan(row);
  });

  app.patch('/api/admin/plans/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return fail(reply, 404, 'NO_SUCH_PLAN', '找不到这个套餐');
    const body = req.body;
    if (!isPlainObject(body)) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const allowed = ['name', 'priceCents', 'baseMs', 'bonusMs', 'level', 'durationDays', 'sort', 'enabled'];
    const keys = Object.keys(body);
    if (keys.length === 0 || !keys.every((k) => allowed.includes(k))) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const cur = planRow(ctx.db, id);
    if (!cur) return fail(reply, 404, 'NO_SUCH_PLAN', '找不到这个套餐');

    let name: string | undefined;
    if ('name' in body && body.name !== undefined) {
      const parsed = typeof body.name === 'string' ? parseText(body.name, MAX_PLAN_NAME) : null;
      if (!parsed) return fail(reply, 400, 'BAD_PLAN_NAME', `套餐名称需要 1 到 ${MAX_PLAN_NAME} 个字`);
      name = parsed;
    }
    let priceCents: number | undefined;
    if ('priceCents' in body && body.priceCents !== undefined) {
      const parsed = parseBoundedInt(body.priceCents, 0, MAX_PRICE_CENTS);
      if (parsed === null) return fail(reply, 400, 'BAD_PRICE', '价格需要是非负整数分');
      priceCents = parsed;
    }
    let baseMs: number | undefined;
    if ('baseMs' in body && body.baseMs !== undefined) {
      const parsed = parseBoundedInt(body.baseMs, 0, MAX_DURATION_MS);
      if (parsed === null) return fail(reply, 400, 'BAD_DURATION', '基础时长需要是非负整数毫秒');
      baseMs = parsed;
    }
    let bonusMs: number | undefined;
    if ('bonusMs' in body && body.bonusMs !== undefined) {
      const parsed = parseBoundedInt(body.bonusMs, 0, MAX_DURATION_MS);
      if (parsed === null) return fail(reply, 400, 'BAD_DURATION', '赠送时长需要是非负整数毫秒');
      bonusMs = parsed;
    }
    const nextBase = baseMs ?? cur.base_ms;
    const nextBonus = bonusMs ?? cur.bonus_ms;
    if (nextBase + nextBonus <= 0 || nextBase + nextBonus > MAX_DURATION_MS) return fail(reply, 400, 'BAD_DURATION', '套餐总时长超出范围');
    let level: number | undefined;
    if ('level' in body && body.level !== undefined) {
      const parsed = parseBoundedInt(body.level, 0, MAX_LEVEL);
      if (parsed === null) return fail(reply, 400, 'BAD_LEVEL', `等级需要是 0 到 ${MAX_LEVEL} 的整数`);
      level = parsed;
    }
    let durationDays: number | undefined;
    if ('durationDays' in body && body.durationDays !== undefined) {
      const parsed = parseBoundedInt(body.durationDays, 0, MAX_DURATION_DAYS);
      if (parsed === null) return fail(reply, 400, 'BAD_DURATION_DAYS', `有效天数需要是 0 到 ${MAX_DURATION_DAYS} 的整数`);
      durationDays = parsed;
    }
    let sort: number | undefined;
    if ('sort' in body && body.sort !== undefined) {
      const parsed = parseBoundedInt(body.sort, -SORT_BOUND, SORT_BOUND);
      if (parsed === null) return fail(reply, 400, 'BAD_SORT', '排序必须是整数');
      sort = parsed;
    }
    let enabled: boolean | undefined;
    if ('enabled' in body && body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
      enabled = body.enabled;
    }
    if (name === undefined && priceCents === undefined && baseMs === undefined && bonusMs === undefined &&
      level === undefined && durationDays === undefined && sort === undefined && enabled === undefined) {
      return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    ctx.db.prepare(`UPDATE plan SET name = ?, price_cents = ?, base_ms = ?, bonus_ms = ?, level = ?, duration_days = ?, sort = ?, enabled = ?
      WHERE id = ? AND removed_at IS NULL`).run(
      name ?? cur.name, priceCents ?? cur.price_cents, nextBase, nextBonus, level ?? cur.level,
      durationDays ?? cur.duration_days, sort ?? cur.sort, enabled === undefined ? cur.enabled : enabled ? 1 : 0, id,
    );
    const updated = planRow(ctx.db, id)!;
    ctx.audit(req, ctx.adminOf(req), 'plan.update', String(id), {
      name: updated.name, priceCents: updated.price_cents, baseMs: updated.base_ms, bonusMs: updated.bonus_ms,
      level: updated.level, durationDays: updated.duration_days, sort: updated.sort, enabled: updated.enabled === 1,
    });
    return toPlan(updated);
  });

  app.delete('/api/admin/plans/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return fail(reply, 404, 'NO_SUCH_PLAN', '找不到这个套餐');
    const cur = planRow(ctx.db, id);
    if (!cur) return fail(reply, 404, 'NO_SUCH_PLAN', '找不到这个套餐');
    ctx.db.prepare('UPDATE plan SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(ctx.now(), id);
    ctx.audit(req, ctx.adminOf(req), 'plan.delete', String(id), { name: cur.name });
    return { ok: true as const };
  });

  // ---- orders ------------------------------------------------------------------------------------------------------

  app.get('/api/admin/orders', guarded, async (req, reply) => {
    const query = req.query as { status?: unknown; limit?: unknown };
    let status: OrderStatus | undefined;
    if (query.status !== undefined && query.status !== '') {
      if (query.status !== 'pending' && query.status !== 'paid' && query.status !== 'cancelled') {
        return fail(reply, 400, 'BAD_REQUEST', '状态只能是 pending、paid 或 cancelled');
      }
      status = query.status;
    }
    let limit = 200;
    if (query.limit !== undefined && query.limit !== '') {
      const parsed = parsePositiveInt(query.limit);
      if (parsed === null) return fail(reply, 400, 'BAD_REQUEST', 'limit 必须是正整数');
      limit = Math.min(parsed, MAX_LIST);
    }
    return listAdminOrders(ctx.db, { status, limit });
  });

  app.post('/api/admin/orders/:orderNo/confirm', guarded, async (req, reply) => {
    const orderNo = (req.params as { orderNo: string }).orderNo;
    if (!orderNo || orderNo.length > 64) return fail(reply, 404, 'NO_SUCH_ORDER', '找不到这个订单');
    const body = req.body;
    if (body !== undefined && (!isPlainObject(body) || !Object.keys(body).every((k) => k === 'note'))) {
      return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    let note: string | undefined;
    if (isPlainObject(body) && body.note !== undefined) {
      const parsed = parseText(body.note, MAX_NOTE);
      if (parsed === null) return fail(reply, 400, 'BAD_NOTE', `备注不能超过 ${MAX_NOTE} 个字`);
      note = parsed;
    }
    const outcome = confirmOrder(ctx.db, orderNo, ctx.adminOf(req).name, note, ctx.now());
    if (!outcome.ok) {
      if (outcome.reason === 'not_found') return fail(reply, 404, 'NO_SUCH_ORDER', '找不到这个订单');
      if (outcome.reason === 'paid') return fail(reply, 409, 'ORDER_PAID', '订单已确认收款');
      return fail(reply, 409, 'ORDER_CANCELLED', '订单已取消');
    }
    const order = outcome.order;
    ctx.audit(req, ctx.adminOf(req), 'order.confirm', orderNo, {
      accountId: order.accountId, accountName: order.accountName, planId: order.planId,
      amountCents: order.amountCents, creditsMs: order.creditsMs, note: order.note || null,
    });
    return order;
  });
}
