import { createHash, randomBytes } from 'node:crypto';
import { transaction, type Db } from './db.ts';

// Invite-code accounts (plan decision 1: internal and invite-code trials first). Codes and login tokens are stored
// only as SHA-256; the code is shown once, when the account is made.

export type Account = { readonly id: number; readonly name: string; readonly balanceMs: number };

const LOGIN_TTL_MS = 30 * 86_400_000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function createAccount(db: Db, name: string, balanceMs: number, now: number, note = ''): { id: number; inviteCode: string } {
  const inviteCode = randomBytes(9).toString('base64url');
  const row = db.prepare('INSERT INTO account (name, note, invite_hash, balance_ms, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .get(name, note, sha256(inviteCode), balanceMs, now) as { id: number };
  return { id: row.id, inviteCode };
}

export function topUp(db: Db, accountId: number, ms: number): void {
  const changed = db.prepare('UPDATE account SET balance_ms = balance_ms + ? WHERE id = ?').run(ms, accountId).changes;
  if (changed !== 1) throw new Error(`no account ${accountId}`);
}

/** Replaces the invite code and invalidates every active login token for this account. */
export function resetInvite(db: Db, accountId: number): string | null {
  return transaction(db, () => {
    const inviteCode = randomBytes(9).toString('base64url');
    const changed = db.prepare('UPDATE account SET invite_hash = ? WHERE id = ?').run(sha256(inviteCode), accountId).changes;
    if (changed !== 1) return null;
    db.prepare('DELETE FROM login WHERE account_id = ?').run(accountId);
    return inviteCode;
  });
}

/** A bearer token for the invite code, or null. */
export function login(db: Db, inviteCode: unknown, now: number): string | null {
  if (typeof inviteCode !== 'string' || inviteCode.length < 8 || inviteCode.length > 64) return null;
  const account = db.prepare('SELECT id FROM account WHERE invite_hash = ? AND disabled_at IS NULL')
    .get(sha256(inviteCode.trim())) as { id: number } | undefined;
  if (!account) return null;
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM login WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO login (token_hash, account_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), account.id, now + LOGIN_TTL_MS);
  return token;
}

export function accountFor(db: Db, authorization: unknown, now: number): Account | null {
  const match = typeof authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(authorization) : null;
  if (!match) return null;
  const row = db.prepare(`SELECT a.id, a.name, a.balance_ms FROM login l JOIN account a ON a.id = l.account_id
    WHERE l.token_hash = ? AND l.expires_at >= ? AND a.disabled_at IS NULL`).get(sha256(match[1]!), now) as { id: number; name: string; balance_ms: number } | undefined;
  return row ? { id: row.id, name: row.name, balanceMs: row.balance_ms } : null;
}
