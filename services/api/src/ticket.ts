import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// A ticket seals one Xmax temporary key for one account with AES-256-GCM. The client only ever holds the ticket;
// the proxy opens it and talks to Xmax with the key inside, so neither the permanent nor the temporary key reaches
// the client (after shanshang apps/server/src/lib/rtToken.js).

/** tryon: any listed garment; character: only the one picture the ticket was issued for (plan PR5d). */
export type Scope = 'tryon' | 'character';

export type Ticket = {
  /** Xmax temporary key. */
  readonly key: string;
  readonly accountId: number;
  /** ms since the Unix epoch. */
  readonly expiresAt: number;
  readonly model: string;
  readonly id: string;
  readonly scope: Scope;
  /** sha256 hex of the character picture's URL for scope character; null for tryon. */
  readonly refHash: string | null;
};

export type Opened = { readonly ok: true; readonly ticket: Ticket } | { readonly ok: false; readonly reason: 'forged' | 'expired' };

const PREFIX = 'av1.';
const IV = 12;
const TAG = 16;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const HASH = /^[0-9a-f]{64}$/;

// A character ticket names its picture; a tryon ticket names none.
const scoped = (scope: unknown, refHash: unknown) =>
  (scope === 'tryon' && refHash === null) || (scope === 'character' && typeof refHash === 'string' && HASH.test(refHash));

const sealKey = (secret: string) => createHash('sha256').update(`avtryon-ticket:v1:${secret}`).digest();

export const newTicketId = (): string => randomBytes(18).toString('base64url');

export function sealTicket(secret: string, ticket: Ticket): string {
  if (!ticket.key || !Number.isSafeInteger(ticket.accountId) || ticket.accountId < 1 || !Number.isFinite(ticket.expiresAt) ||
    !ticket.model || ticket.model.length > 64 || !ID.test(ticket.id) || !scoped(ticket.scope, ticket.refHash)) throw new Error('invalid ticket');
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', sealKey(secret), iv);
  const plain = Buffer.from(JSON.stringify({
    k: ticket.key, a: ticket.accountId, e: ticket.expiresAt, m: ticket.model, i: ticket.id, s: ticket.scope, r: ticket.refHash,
  }));
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** graceMs lets heartbeat and close through shortly after expiry, so a session can still end cleanly. */
export function openTicket(secret: string, token: unknown, now: number, graceMs = 0): Opened {
  const forged = { ok: false, reason: 'forged' } as const;
  if (typeof token !== 'string' || token.length > 4096 || !/^av1\.[A-Za-z0-9_-]+$/.test(token)) return forged;
  const encoded = token.slice(PREFIX.length);
  const raw = Buffer.from(encoded, 'base64url');
  if (raw.length <= IV + TAG || raw.toString('base64url') !== encoded) return forged;
  let payload: unknown;
  try {
    const decipher = createDecipheriv('aes-256-gcm', sealKey(secret), raw.subarray(0, IV));
    decipher.setAuthTag(raw.subarray(IV, IV + TAG));
    payload = JSON.parse(Buffer.concat([decipher.update(raw.subarray(IV + TAG)), decipher.final()]).toString('utf8'));
  } catch {
    return forged;
  }
  const p = payload as Record<string, unknown>;
  if (typeof p !== 'object' || p === null || typeof p.k !== 'string' || !p.k || !Number.isSafeInteger(p.a) ||
    typeof p.e !== 'number' || typeof p.m !== 'string' || typeof p.i !== 'string' || !ID.test(p.i)) return forged;
  // Tickets sealed before PR5d carry no scope; they were all tryon.
  const scope = p.s ?? 'tryon';
  const refHash = p.r ?? null;
  if (!scoped(scope, refHash)) return forged;
  if (now > p.e + graceMs) return { ok: false, reason: 'expired' };
  return { ok: true, ticket: { key: p.k, accountId: p.a as number, expiresAt: p.e, model: p.m, id: p.i, scope: scope as Scope, refHash: refHash as string | null } };
}
