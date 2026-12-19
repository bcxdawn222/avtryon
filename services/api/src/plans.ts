import { transaction, type Db } from './db.ts';

// Paid time plans. Example prices live in one place (PLAN_SEEDS); no payment gateway is connected yet.

export type Plan = {
  readonly id: number;
  readonly name: string;
  readonly priceCents: number;
  readonly baseMs: number;
  readonly bonusMs: number;
  readonly creditsMs: number;
  readonly level: number;
  readonly durationDays: number;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
};

export type PlanSeed = {
  readonly name: string;
  readonly priceCents: number;
  readonly baseMs: number;
  readonly bonusMs: number;
  readonly level: number;
  readonly durationDays: number;
  readonly sort: number;
};

const HOUR_MS = 3_600_000;

/** Default tiers: 1 h / 10 h (+10%) / 30 h (+10%). Example prices in CNY cents. */
export const PLAN_SEEDS: readonly PlanSeed[] = [
  { name: '1 小时体验版', priceCents: 990, baseMs: 1 * HOUR_MS, bonusMs: 0, level: 1, durationDays: 1, sort: 10 },
  { name: '10 小时畅享版', priceCents: 8900, baseMs: 10 * HOUR_MS, bonusMs: 1 * HOUR_MS, level: 2, durationDays: 30, sort: 20 },
  { name: '30 小时超值版', priceCents: 23900, baseMs: 30 * HOUR_MS, bonusMs: 3 * HOUR_MS, level: 3, durationDays: 60, sort: 30 },
];

export type RawPlanRow = {
  id: number;
  name: string;
  price_cents: number;
  base_ms: number;
  bonus_ms: number;
  level: number;
  duration_days: number;
  sort: number;
  enabled: number;
  created_at: number;
};

export const toPlan = (r: RawPlanRow): Plan => ({
  id: r.id,
  name: r.name,
  priceCents: r.price_cents,
  baseMs: r.base_ms,
  bonusMs: r.bonus_ms,
  creditsMs: r.base_ms + r.bonus_ms,
  level: r.level,
  durationDays: r.duration_days,
  sort: r.sort,
  enabled: r.enabled === 1,
  createdAt: r.created_at,
});

export const PLAN_SELECT = `SELECT id, name, price_cents, base_ms, bonus_ms, level, duration_days, sort, enabled, created_at
  FROM plan`;

/** Seeds the default plans once, when the table is completely empty. */
export function seedPlans(db: Db, now: number): number {
  return transaction(db, () => {
    const existing = (db.prepare('SELECT count(*) AS n FROM plan').get() as { n: number }).n;
    if (existing > 0) return 0;
    const insert = db.prepare(`INSERT INTO plan (name, price_cents, base_ms, bonus_ms, level, duration_days, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    for (const p of PLAN_SEEDS) insert.run(p.name, p.priceCents, p.baseMs, p.bonusMs, p.level, p.durationDays, p.sort, now);
    return PLAN_SEEDS.length;
  });
}

/** Enabled plans for signed-in users. */
export function listPublicPlans(db: Db): Plan[] {
  return (db.prepare(`${PLAN_SELECT} WHERE enabled = 1 AND removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as RawPlanRow[]).map(toPlan);
}

/** Every non-removed plan, including disabled ones (admin). */
export function listAllPlans(db: Db): Plan[] {
  return (db.prepare(`${PLAN_SELECT} WHERE removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as RawPlanRow[]).map(toPlan);
}

export function getPlan(db: Db, id: number): Plan | null {
  const row = db.prepare(`${PLAN_SELECT} WHERE id = ? AND removed_at IS NULL`).get(id) as RawPlanRow | undefined;
  return row ? toPlan(row) : null;
}

export function planRow(db: Db, id: number): RawPlanRow | null {
  return (db.prepare(`${PLAN_SELECT} WHERE id = ? AND removed_at IS NULL`).get(id) as RawPlanRow | undefined) ?? null;
}
