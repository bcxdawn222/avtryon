import type { FastifyReply, FastifyRequest } from 'fastify';
import { accountFor, loginHash, LOGIN_TTL_MS } from './accounts.ts';
import { revokeAccountSessions } from './book.ts';
import { transaction, type Db } from './db.ts';

const COOKIE = '__Secure-mira_session';
const ATTRIBUTES = 'Path=/avtryon/api/; Secure; HttpOnly; SameSite=Strict';

export function webClient(req: FastifyRequest): boolean {
  return req.headers['x-mira-web'] === '1' || cookie(req) !== undefined;
}

function cookie(req: FastifyRequest): string | undefined {
  return req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

export function trustedRequest(req: FastifyRequest, webOrigin: string): boolean {
  if (!webClient(req)) return !(webOrigin && req.headers.origin === webOrigin && req.routeOptions.url === '/api/login');
  if (!webOrigin || req.headers.authorization) return false;
  const origin = req.headers.origin;
  if (origin && origin !== webOrigin) return false;
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return false;
  return req.method === 'GET' || req.method === 'HEAD' || origin === webOrigin;
}

export function authorization(req: FastifyRequest) {
  const value = cookie(req);
  return value !== undefined ? `Bearer ${value}` : req.headers.authorization;
}

export function loginReply(req: FastifyRequest, reply: FastifyReply, token: string, remember: boolean) {
  if (!webClient(req)) return { token };
  const ttl = remember ? `; Max-Age=${LOGIN_TTL_MS / 1000}` : '';
  reply.header('Set-Cookie', `${COOKIE}=${token}; ${ATTRIBUTES}${ttl}`);
  return { signedIn: true };
}

export function logout(db: Db, req: FastifyRequest, reply: FastifyReply, now: number): void {
  const auth = authorization(req);
  const account = accountFor(db, auth, now);
  if (account) transaction(db, () => {
    const hash = loginHash(auth);
    revokeAccountSessions(db, account.id, now, hash);
    db.prepare('DELETE FROM login WHERE token_hash = ?').run(hash);
  });
  if (webClient(req)) reply.header('Set-Cookie', `${COOKIE}=; ${ATTRIBUTES}; Max-Age=0`);
}
