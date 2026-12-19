import { createHash, randomBytes } from 'node:crypto';
import { transaction, type Db } from './db.ts';
import { creditInTx } from './wallet.ts';

// Redeem codes. Only SHA-256(code) is stored; the plaintext is returned once by the batch generation call.

export type RedeemCodeStatus = 'unused' | 'redeemed' | 'void';

export type RedeemCodeRow = {
  readonly id: number;
  readonly amountMs: number;
  readonly status: RedeemCodeStatus;
  readonly batch: string;
  readonly note: string;
  readonly createdAt: number;
  readonly redeemedBy: number | null;
  readonly redeemedByName: string | null;
  readonly redeemedAt: number | null;
  readonly voidedAt: number | null;
};

export type CreatedRedeemCode = RedeemCodeRow & { readonly code: string };

export type CreatedCodes = {
  readonly batch: string;
  readonly amountMs: number;
  readonly count: number;
  /** Plaintext codes, shown only in this response. */
  readonly codes: readonly string[];
  readonly items: readonly CreatedRedeemCode[];
};

export const MAX_CODE_COUNT = 500;
export const MAX_BATCH_LENGTH = 64;
const MAX_CODE_LENGTH = 128;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function hashRedeemCode(code: string): string {
  return sha256(code);
}

export function generateRedeemCode(): string {
  return `avrc_${randomBytes(12).toString('base64url')}`;
}

function defaultBatch(now: number): string {
  const stamp = new Date(now).toISOString().replace(/\D/g, '').slice(0, 14);
  return `B${stamp}`;
}

type RawRow = {
  id: number;
  amount_ms: number;
  status: RedeemCodeStatus;
  batch: string;
  note: string;
  created_at: number;
  redeemed_by: number | null;
  redeemed_by_name: string | null;
  redeemed_at: number | null;
  voided_at: number | null;
};

const toRow = (r: RawRow): RedeemCodeRow => ({
  id: r.id,
  amountMs: r.amount_ms,
  status: r.status,
  batch: r.batch,
  note: r.note,
  createdAt: r.created_at,
  redeemedBy: r.redeemed_by,
  redeemedByName: r.redeemed_by_name,
  redeemedAt: r.redeemed_at,
  voidedAt: r.voided_at,
});

const SELECT = `SELECT c.id, c.amount_ms, c.status, c.batch, c.note, c.created_at, c.redeemed_by, c.redeemed_at, c.voided_at,
  a.name AS redeemed_by_name FROM redeem_code c LEFT JOIN account a ON a.id = c.redeemed_by`;

export function createRedeemCodes(db: Db, input: { readonly amountMs: number; readonly count: number; readonly batch: string; readonly note: string; readonly now: number }): CreatedCodes {
  const batch = input.batch || defaultBatch(input.now);
  return transaction(db, () => {
    const insert = db.prepare(`INSERT INTO redeem_code (code_hash, amount_ms, status, batch, created_at, note)
      VALUES (?, ?, 'unused', ?, ?, ?) RETURNING id`);
    const items: CreatedRedeemCode[] = [];
    for (let i = 0; i < input.count; i += 1) {
      const code = generateRedeemCode();
      const row = insert.get(hashRedeemCode(code), input.amountMs, batch, input.now, input.note) as { id: number };
      items.push({
        id: row.id,
        code,
        amountMs: input.amountMs,
        status: 'unused',
        batch,
        note: input.note,
        createdAt: input.now,
        redeemedBy: null,
        redeemedByName: null,
        redeemedAt: null,
        voidedAt: null,
      });
    }
    return { batch, amountMs: input.amountMs, count: input.count, codes: items.map((i) => i.code), items };
  });
}

export function listRedeemCodes(db: Db, filter: { readonly status?: RedeemCodeStatus; readonly batch?: string; readonly limit?: number } = {}): RedeemCodeRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.status) {
    where.push('c.status = ?');
    params.push(filter.status);
  }
  if (filter.batch) {
    where.push('c.batch = ?');
    params.push(filter.batch);
  }
  params.push(filter.limit ?? MAX_CODE_COUNT);
  const rows = db.prepare(`${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
    ORDER BY c.created_at DESC, c.id DESC LIMIT ?`).all(...params) as RawRow[];
  return rows.map(toRow);
}

export function redeemCodeRow(db: Db, id: number): RedeemCodeRow | null {
  const row = db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as RawRow | undefined;
  return row ? toRow(row) : null;
}

export type VoidOutcome = 'voided' | 'not_found' | 'redeemed' | 'already_void';

export function voidRedeemCode(db: Db, id: number, now: number): VoidOutcome {
  return transaction(db, () => {
    const row = db.prepare('SELECT status FROM redeem_code WHERE id = ?').get(id) as { status: RedeemCodeStatus } | undefined;
    if (!row) return 'not_found';
    if (row.status === 'redeemed') return 'redeemed';
    if (row.status === 'void') return 'already_void';
    const changed = db.prepare(`UPDATE redeem_code SET status = 'void', voided_at = ? WHERE id = ? AND status = 'unused'`).run(now, id).changes;
    return changed === 1 ? 'voided' : 'redeemed';
  });
}

export type RedeemOutcome =
  | { readonly ok: true; readonly creditedMs: number; readonly balanceMs: number; readonly codeId: number }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string };

/** Atomically marks an unused code redeemed, credits the account and writes the `redeem` ledger row. */
export function redeemCode(db: Db, accountId: number, rawCode: unknown, now: number): RedeemOutcome {
  if (typeof rawCode !== 'string') return { ok: false, status: 400, code: 'BAD_CODE', message: '请输入卡密' };
  const code = rawCode.trim();
  if (!code || code.length > MAX_CODE_LENGTH) return { ok: false, status: 400, code: 'BAD_CODE', message: '请输入正确的卡密' };
  return transaction(db, () => {
    const row = db.prepare('SELECT id, amount_ms, status, batch FROM redeem_code WHERE code_hash = ?')
      .get(hashRedeemCode(code)) as { id: number; amount_ms: number; status: RedeemCodeStatus; batch: string } | undefined;
    if (!row) return { ok: false, status: 404, code: 'CODE_NOT_FOUND', message: '卡密不存在' };
    if (row.status === 'redeemed') return { ok: false, status: 409, code: 'CODE_USED', message: '卡密已被使用' };
    if (row.status === 'void') return { ok: false, status: 409, code: 'CODE_VOID', message: '卡密已作废' };
    const changed = db.prepare(`UPDATE redeem_code SET status = 'redeemed', redeemed_by = ?, redeemed_at = ? WHERE id = ? AND status = 'unused'`)
      .run(accountId, now, row.id).changes;
    if (changed !== 1) return { ok: false, status: 409, code: 'CODE_USED', message: '卡密已被使用' };
    const credited = creditInTx(db, accountId, row.amount_ms, {
      kind: 'redeem', ref: `code:${row.id}`, note: row.batch ? `卡密兑换（批次 ${row.batch}）` : '卡密兑换', now,
    });
    if (!credited) throw new Error(`no account ${accountId}`);
    return { ok: true, creditedMs: credited.deltaMs, balanceMs: credited.balanceMs, codeId: row.id };
  });
}
