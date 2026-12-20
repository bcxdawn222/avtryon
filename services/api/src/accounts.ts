import { revokeAccountSessions } from './book.ts';
import { createHash, randomBytes } from 'node:crypto';
import { transaction, type Db } from './db.ts';
import { adjustInTx, appendLedger } from './wallet.ts';

// Invite-code accounts (plan decision 1: internal and invite-code trials first). Codes and login tokens are stored
// only as SHA-256; the code is shown once, when the account is made.

export type Account = { readonly id: number; readonly name: string; readonly balanceMs: number; readonly expiresAt: number };

export const LOGIN_TTL_MS = 30 * 86_400_000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function createAccount(db: Db, name: string, balanceMs: number, now: number, note = '', audit?: (id: number) => void): { id: number; inviteCode: string } {
  const inviteCode = randomBytes(9).toString('base64url');
  return transaction(db, () => {
    const row = db.prepare('INSERT INTO account (name, note, invite_hash, balance_ms, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
      .get(name, note, sha256(inviteCode), balanceMs, now) as { id: number };
    // Opening time is recorded as an adjustment so the ledger reconciles with the balance.
    if (balanceMs !== 0) {
      appendLedger(db, { accountId: row.id, deltaMs: balanceMs, kind: 'adjust', ref: 'account', note: '开户初始时长', now, balanceAfterMs: balanceMs });
    }
    audit?.(row.id);
    return { id: row.id, inviteCode };
  });
}

/** Manual top-up (CLI): adds ms (may be negative) and records an `adjust` ledger row. */
export function topUp(db: Db, accountId: number, ms: number, now = Date.now(), note = '命令行充值'): void {
  const changed = transaction(db, () => adjustInTx(db, accountId, ms, { note, ref: 'topup', now, clampZero: false }));
  if (!changed) throw new Error(`no account ${accountId}`);
}

/** Replaces the invite code and invalidates every active login token for this account. */
export function resetInvite(db: Db, accountId: number, now = Date.now()): string | null {
  return transaction(db, () => {
    const inviteCode = randomBytes(9).toString('base64url');
    const changed = db.prepare('UPDATE account SET invite_hash = ? WHERE id = ?').run(sha256(inviteCode), accountId).changes;
    if (changed !== 1) return null;
    revokeAccountSessions(db, accountId, now);
    db.prepare('DELETE FROM login WHERE account_id = ?').run(accountId);
    return inviteCode;
  });
}

export function inviteAccount(db: Db, code: unknown): number | null {
  if (typeof code !== 'string' || code.length < 8 || code.length > 64) return null;
  const row = db.prepare('SELECT id FROM account WHERE invite_hash = ? AND disabled_at IS NULL').get(sha256(code.trim()));
  return typeof row?.id === 'number' ? row.id : null;
}

export function issueLogin(db: Db, accountId: number, now: number, legacyDesktop = false): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM login WHERE expires_at <= ?').run(now);
  const ttl = legacyDesktop ? 12 * 60 * 60_000 : LOGIN_TTL_MS;
  db.prepare('INSERT INTO login (token_hash, account_id, expires_at, verified, legacy_desktop) VALUES (?, ?, ?, 1, ?)')
    .run(sha256(token), accountId, now + ttl, Number(legacyDesktop));
  return token;
}

export function loginHash(authorization: unknown): string {
  const match = typeof authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(authorization) : null;
  return match ? sha256(match[1]!) : '';
}

export function accountFor(db: Db, authorization: unknown, now: number): Account | null {
  const hash = loginHash(authorization);
  if (!hash) return null;
  const row = db.prepare(`SELECT a.id, a.name, a.balance_ms, l.expires_at FROM login l JOIN account a ON a.id = l.account_id
    WHERE l.token_hash = ? AND l.verified = 1 AND l.expires_at > ? AND a.disabled_at IS NULL`).get(hash, now) as { id: number; name: string; balance_ms: number; expires_at: number } | undefined;
  return row ? { id: row.id, name: row.name, balanceMs: row.balance_ms, expiresAt: row.expires_at } : null;
}
