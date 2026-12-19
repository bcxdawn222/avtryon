import { randomBytes } from 'node:crypto';
import { transaction, type Db } from './db.ts';
import type { Plan } from './plans.ts';
import { creditInTx } from './wallet.ts';

// Internal time orders. No payment gateway yet: an order stays `pending` until an admin confirms it; only then is the
// account credited and the order marked `paid`.

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export type Order = {
  readonly id: number;
  readonly orderNo: string;
  readonly planId: number;
  readonly planName: string;
  readonly amountCents: number;
  readonly creditsMs: number;
  readonly status: OrderStatus;
  readonly createdAt: number;
  readonly paidAt: number | null;
  readonly paidBy: string | null;
  readonly note: string;
  readonly cancelledAt: number | null;
};

export type AdminOrder = Order & {
  readonly accountId: number;
  readonly accountName: string;
};

export type OrderPage = {
  readonly items: Order[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
};

type RawOrderRow = {
  id: number;
  order_no: string;
  account_id: number;
  plan_id: number;
  plan_name: string;
  amount_cents: number;
  credits_ms: number;
  status: OrderStatus;
  created_at: number;
  paid_at: number | null;
  paid_by: string | null;
  note: string;
  cancelled_at: number | null;
};

type RawAdminOrderRow = RawOrderRow & { account_name: string };

const toOrder = (r: RawOrderRow): Order => ({
  id: r.id,
  orderNo: r.order_no,
  planId: r.plan_id,
  planName: r.plan_name,
  amountCents: r.amount_cents,
  creditsMs: r.credits_ms,
  status: r.status,
  createdAt: r.created_at,
  paidAt: r.paid_at,
  paidBy: r.paid_by,
  note: r.note,
  cancelledAt: r.cancelled_at,
});

const toAdminOrder = (r: RawAdminOrderRow): AdminOrder => ({ ...toOrder(r), accountId: r.account_id, accountName: r.account_name });

const ORDER_COLUMNS = `o.id, o.order_no, o.account_id, o.plan_id, o.plan_name, o.amount_cents, o.credits_ms, o.status,
  o.created_at, o.paid_at, o.paid_by, o.note, o.cancelled_at`;

function makeOrderNo(now: number): string {
  const d = new Date(now);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  return `AV${stamp}${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function createOrder(db: Db, accountId: number, plan: Plan, now: number): Order {
  const creditsMs = plan.baseMs + plan.bonusMs;
  const orderNo = makeOrderNo(now);
  const row = db.prepare(`INSERT INTO orders (order_no, account_id, plan_id, plan_name, amount_cents, credits_ms, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) RETURNING *`)
    .get(orderNo, accountId, plan.id, plan.name, plan.priceCents, creditsMs, now) as RawOrderRow;
  return toOrder(row);
}

export function listAccountOrders(db: Db, accountId: number, page: number, pageSize: number): OrderPage {
  const total = (db.prepare('SELECT count(*) AS n FROM orders WHERE account_id = ?').get(accountId) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM orders WHERE account_id = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(accountId, pageSize, (page - 1) * pageSize) as RawOrderRow[];
  return { items: rows.map(toOrder), page, pageSize, total };
}

export function getAccountOrder(db: Db, accountId: number, orderNo: string): Order | null {
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ? AND account_id = ?').get(orderNo, accountId) as RawOrderRow | undefined;
  return row ? toOrder(row) : null;
}

export type CancelOutcome =
  | { readonly ok: true; readonly order: Order }
  | { readonly ok: false; readonly reason: 'not_found' | 'paid' | 'cancelled' };

export function cancelOrder(db: Db, accountId: number, orderNo: string, now: number): CancelOutcome {
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM orders WHERE order_no = ? AND account_id = ?').get(orderNo, accountId) as RawOrderRow | undefined;
    if (!row) return { ok: false, reason: 'not_found' } as const;
    if (row.status === 'paid') return { ok: false, reason: 'paid' } as const;
    if (row.status === 'cancelled') return { ok: false, reason: 'cancelled' } as const;
    const updated = db.prepare(`UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE order_no = ? AND account_id = ? AND status = 'pending'
      RETURNING *`).get(now, orderNo, accountId) as RawOrderRow;
    return { ok: true, order: toOrder(updated) } as const;
  });
}

export type ConfirmOutcome =
  | { readonly ok: true; readonly order: AdminOrder }
  | { readonly ok: false; readonly reason: 'not_found' | 'paid' | 'cancelled' };

export function adminOrder(db: Db, orderNo: string): AdminOrder | null {
  const row = db.prepare(`SELECT ${ORDER_COLUMNS}, a.name AS account_name FROM orders o JOIN account a ON a.id = o.account_id
    WHERE o.order_no = ?`).get(orderNo) as RawAdminOrderRow | undefined;
  return row ? toAdminOrder(row) : null;
}

export function listAdminOrders(db: Db, options: { readonly status?: OrderStatus; readonly limit?: number } = {}): AdminOrder[] {
  const where = options.status ? 'WHERE o.status = ?' : '';
  const params: (string | number)[] = options.status ? [options.status, options.limit ?? 200] : [options.limit ?? 200];
  const rows = db.prepare(`SELECT ${ORDER_COLUMNS}, a.name AS account_name FROM orders o JOIN account a ON a.id = o.account_id
    ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`).all(...params) as RawAdminOrderRow[];
  return rows.map(toAdminOrder);
}

/**
 * Confirms one pending order: credits account.balance_ms, writes a `recharge` ledger row and marks the order paid in one
 * transaction. A paid or cancelled order is refused; a second confirm never credits twice.
 */
export function confirmOrder(db: Db, orderNo: string, adminName: string, note: string | undefined, now: number): ConfirmOutcome {
  return transaction(db, () => {
    const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo) as RawOrderRow | undefined;
    if (!row) return { ok: false, reason: 'not_found' } as const;
    if (row.status === 'paid') return { ok: false, reason: 'paid' } as const;
    if (row.status === 'cancelled') return { ok: false, reason: 'cancelled' } as const;
    const nextNote = note === undefined ? row.note : note;
    const credited = creditInTx(db, row.account_id, row.credits_ms, {
      kind: 'recharge', ref: `order:${orderNo}`, note: nextNote || `订单充值（${row.plan_name}）`, now,
    });
    if (!credited) throw new Error(`no account ${row.account_id}`);
    db.prepare(`UPDATE orders SET status = 'paid', paid_at = ?, paid_by = ?, note = ? WHERE order_no = ? AND status = 'pending'`)
      .run(now, adminName, nextNote, orderNo);
    return { ok: true, order: adminOrder(db, orderNo)! } as const;
  });
}
