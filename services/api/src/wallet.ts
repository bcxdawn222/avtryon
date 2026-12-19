import { transaction, type Db } from './db.ts';

// The time wallet. account.balance_ms is the authoritative balance; wallet_ledger keeps one row per change so the
// history can be reconciled (sum of deltas equals the balance for accounts created after the ledger shipped).

export type WalletKind = 'recharge' | 'redeem' | 'adjust' | 'consume' | 'refund';

export type LedgerItem = {
  readonly id: number;
  readonly kind: WalletKind;
  readonly deltaMs: number;
  readonly balanceAfterMs: number;
  readonly note: string;
  readonly createdAt: number;
  readonly ref: string;
};

export type LedgerPage = {
  readonly items: LedgerItem[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
};

export const LEDGER_DEFAULT_PAGE_SIZE = 20;
export const LEDGER_MAX_PAGE_SIZE = 100;

export type BalanceChange = {
  readonly beforeMs: number;
  readonly afterMs: number;
  readonly deltaMs: number;
};

export type PageQuery = { readonly page?: unknown; readonly pageSize?: unknown };

/** Parses ?page=&pageSize=. Invalid values give null so the route can answer 400. */
export function parsePageQuery(query: PageQuery, defaultPageSize = LEDGER_DEFAULT_PAGE_SIZE, maxPageSize = LEDGER_MAX_PAGE_SIZE):
  { readonly page: number; readonly pageSize: number } | null {
  const read = (value: unknown, fallback: number): number | null => {
    if (value === undefined || value === '') return fallback;
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
    if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
      const n = Number(value);
      return Number.isSafeInteger(n) ? n : null;
    }
    return null;
  };
  const page = read(query.page, 1);
  const pageSize = read(query.pageSize, defaultPageSize);
  if (page === null || pageSize === null) return null;
  return { page, pageSize: Math.min(pageSize, maxPageSize) };
}

type LedgerDbRow = {
  id: number;
  kind: WalletKind;
  delta_ms: number;
  balance_after_ms: number;
  note: string;
  created_at: number;
  ref: string;
};

/** Appends one ledger row. The caller must already have changed account.balance_ms inside the same transaction. */
export function appendLedger(
  db: Db,
  input: {
    readonly accountId: number;
    readonly deltaMs: number;
    readonly kind: WalletKind;
    readonly ref?: string;
    readonly note?: string;
    readonly now: number;
    readonly balanceAfterMs: number;
  },
): number {
  return Number(db.prepare(`INSERT INTO wallet_ledger (account_id, delta_ms, kind, ref, note, created_at, balance_after_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    input.accountId, input.deltaMs, input.kind, input.ref ?? '', input.note ?? '', input.now, input.balanceAfterMs,
  ).lastInsertRowid);
}

/**
 * Adds deltaMs (no floor when clampZero is false, floor 0 when true) and writes the ledger row. Must run inside a
 * transaction. The ledger delta is the actual balance change, so a clamped adjustment still reconciles.
 */
export function adjustInTx(
  db: Db,
  accountId: number,
  deltaMs: number,
  options: { readonly kind?: WalletKind; readonly ref?: string; readonly note?: string; readonly now: number; readonly clampZero: boolean },
): BalanceChange | null {
  const before = db.prepare('SELECT balance_ms FROM account WHERE id = ?').get(accountId) as { balance_ms: number } | undefined;
  if (!before) return null;
  const after = options.clampZero
    ? db.prepare('UPDATE account SET balance_ms = MAX(0, balance_ms + ?) WHERE id = ? RETURNING balance_ms')
      .get(deltaMs, accountId) as { balance_ms: number }
    : db.prepare('UPDATE account SET balance_ms = balance_ms + ? WHERE id = ? RETURNING balance_ms')
      .get(deltaMs, accountId) as { balance_ms: number };
  const actualDelta = after.balance_ms - before.balance_ms;
  appendLedger(db, {
    accountId,
    deltaMs: actualDelta,
    kind: options.kind ?? 'adjust',
    ref: options.ref ?? '',
    note: options.note ?? '',
    now: options.now,
    balanceAfterMs: after.balance_ms,
  });
  return { beforeMs: before.balance_ms, afterMs: after.balance_ms, deltaMs: actualDelta };
}

/** Adds a credit (recharge/redeem/refund/adjust) and writes the ledger row. Must run inside a transaction. */
export function creditInTx(
  db: Db,
  accountId: number,
  deltaMs: number,
  options: { readonly kind: Exclude<WalletKind, 'consume'>; readonly ref?: string; readonly note?: string; readonly now: number },
): { readonly deltaMs: number; readonly balanceMs: number } | null {
  if (!Number.isSafeInteger(deltaMs) || deltaMs <= 0) throw new Error('credit must be a positive safe integer');
  const row = db.prepare('UPDATE account SET balance_ms = balance_ms + ? WHERE id = ? RETURNING balance_ms')
    .get(deltaMs, accountId) as { balance_ms: number } | undefined;
  if (!row) return null;
  appendLedger(db, {
    accountId,
    deltaMs,
    kind: options.kind,
    ref: options.ref ?? '',
    note: options.note ?? '',
    now: options.now,
    balanceAfterMs: row.balance_ms,
  });
  return { deltaMs, balanceMs: row.balance_ms };
}

/** Standalone credit: wraps creditInTx in its own transaction. */
export function creditAccount(
  db: Db,
  accountId: number,
  deltaMs: number,
  options: { readonly kind: Exclude<WalletKind, 'consume'>; readonly ref?: string; readonly note?: string; readonly now: number },
): { readonly deltaMs: number; readonly balanceMs: number } | null {
  return transaction(db, () => creditInTx(db, accountId, deltaMs, options));
}

/** Adjusts the balance with floor 0 and writes an `adjust` ledger row. Returns null when the account is missing. */
export function adjustAccount(db: Db, accountId: number, deltaMs: number, options: { readonly note?: string; readonly ref?: string; readonly now: number }): BalanceChange | null {
  return transaction(db, () => adjustInTx(db, accountId, deltaMs, { ...options, kind: 'adjust', clampZero: true }));
}

export function listLedger(db: Db, accountId: number, page: number, pageSize: number): LedgerPage {
  const total = (db.prepare('SELECT count(*) AS n FROM wallet_ledger WHERE account_id = ?').get(accountId) as { n: number }).n;
  const rows = db.prepare(`SELECT id, kind, delta_ms, balance_after_ms, note, created_at, ref
    FROM wallet_ledger WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(accountId, pageSize, (page - 1) * pageSize) as LedgerDbRow[];
  return {
    items: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      deltaMs: r.delta_ms,
      balanceAfterMs: r.balance_after_ms,
      note: r.note,
      createdAt: r.created_at,
      ref: r.ref,
    })),
    page,
    pageSize,
    total,
  };
}
