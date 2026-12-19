import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { accountFor, inviteAccount, issueLogin, loginHash, LOGIN_TTL_MS } from './accounts.ts';
import { hashPassword, verifyPassword } from './admin/crypto.ts';
import { transaction, type Db } from './db.ts';
import { revokeAccountSessions } from './book.ts';
import { authorization, loginReply, logout, webClient } from './session-auth.ts';
import { makePuzzle } from './puzzle.ts';

type Mode = 'password' | 'bind' | 'invite';
type Challenge = { ip: string; mode: Mode; offset: number; expires: number };
const isMode = (value: unknown): value is Mode => value === 'password' || value === 'bind' || value === 'invite';
const fail = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ success: false, code, message });
const slowDown = (reply: FastifyReply) => fail(reply, 429, 'TOO_MANY_REQUESTS', '试得太频繁，请一分钟后再试');

function perMinute(now: () => number) {
  const counters = new Map<string, { count: number; expires: number }>();
  return (key: string, limit: number) => {
    const t = now();
    for (const [k, row] of counters) {
      if (row.expires > t) break;
      counters.delete(k);
    }
    const hit = counters.get(key);
    if (hit) return ++hit.count <= limit;
    if (counters.size >= 4096) return false;
    counters.set(key, { count: 1, expires: t + 60_000 });
    return true;
  };
}

function bind(db: Db, code: unknown, username: string, hash: string, now: number) {
  return transaction(db, () => {
    const id = inviteAccount(db, code);
    if (id === null) return null;
    const inserted = db.prepare(`INSERT INTO account_credentials (account_id, username, password_hash, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(id, username, hash, now);
    if (inserted.changes !== 1) return null;
    revokeAccountSessions(db, id, now);
    db.prepare('DELETE FROM login WHERE account_id = ?').run(id);
    return issueLogin(db, id, now);
  });
}

async function passwordLogin(db: Db, username: string, password: string, now: () => number) {
  const row = db.prepare('SELECT account_id, password_hash FROM account_credentials WHERE username = ?').get(username);
  if (typeof row?.password_hash !== 'string' || typeof row.account_id !== 'number') {
    await hashPassword(password);
    return null;
  }
  if (!await verifyPassword(password, row.password_hash)) return null;
  const id = row.account_id;
  return transaction(db, () => {
    const active = db.prepare('SELECT id FROM account WHERE id = ? AND disabled_at IS NULL').get(id);
    return active ? issueLogin(db, id, now()) : null;
  });
}

export function registerLogin(app: FastifyInstance, db: Db, now: () => number, generate = makePuzzle) {
  app.post('/api/logout', async (req, reply) => {
    logout(db, req, reply, now());
    return { ok: true };
  });
  const challenges = new Map<string, Challenge>();
  const allow = perMinute(now);
  // Old desktop clients only have an invitation field. Never exchange a permanent invitation there.
  const pending = new Map<string, { account: number; login: string; expires: number }>();
  const digest = (code: string) => createHash('sha256').update(code).digest('hex');
  app.post('/api/me/desktop-code', async (req, reply) => {
    const t = now();
    const auth = authorization(req);
    const account = webClient(req) && accountFor(db, auth, t);
    if (!account) return fail(reply, 401, 'NOT_SIGNED_IN', '请先网页登录');
    if (account.expiresAt - t < LOGIN_TTL_MS - 300_000) {
      return fail(reply, 403, 'REAUTH', '请先返回试穿，退出并重新登录后，5 分钟内领取');
    }
    if (!allow(`desktop:${account.id}`, 3)) return slowDown(reply);
    for (const [hash, entry] of pending) {
      if (entry.expires <= t || entry.account === account.id) pending.delete(hash);
    }
    if (pending.size >= 1024) return slowDown(reply);
    const code = randomBytes(12).toString('base64url');
    pending.set(digest(code), { account: account.id, login: loginHash(auth), expires: t + 120_000 });
    return { code };
  });
  app.post('/api/me/revoke-desktop', async (req, reply) => {
    const t = now();
    const account = webClient(req) && accountFor(db, authorization(req), t);
    if (!account) return fail(reply, 401, 'NOT_SIGNED_IN', '请先网页登录');
    for (const [hash, entry] of pending) if (entry.account === account.id) pending.delete(hash);
    transaction(db, () => {
      const rows = db.prepare('SELECT token_hash FROM login WHERE account_id = ? AND legacy_desktop = 1').all(account.id);
      for (const row of rows) revokeAccountSessions(db, account.id, t, String(row.token_hash));
      db.prepare('DELETE FROM login WHERE account_id = ? AND legacy_desktop = 1').run(account.id);
    });
    return { ok: true };
  });
  app.post<{ Body: Record<string, unknown> }>('/api/login/puzzle', async (req, reply) => {
    const mode = req.body?.mode;
    if (!isMode(mode)) return fail(reply, 400, 'BAD_REQUEST', '请选择登录方式');
    if (!allow(`puzzle:${req.ip}`, 24)) return slowDown(reply);
    const t = now();
    for (const [key, row] of challenges) {
      if (row.expires > t) break;
      challenges.delete(key);
    }
    if (challenges.size >= 1024) return slowDown(reply);
    const id = randomBytes(24).toString('base64url');
    const { offset, image, piece } = generate();
    challenges.set(id, { ip: req.ip, mode, offset, expires: t + 120_000 });
    return { id, image, piece };
  });

  app.post<{ Body: Record<string, unknown> }>('/api/login', async (req, reply) => {
    if (!allow(`login:${req.ip}`, 10)) return slowDown(reply);
    const body = req.body;
    if (!body || typeof body !== 'object') return fail(reply, 400, 'BAD_REQUEST', '请填写登录信息');
    const { mode, id, offset, code, username, password } = body;
    if (Object.keys(body).length === 1 && Object.hasOwn(body, 'code')) {
      if (req.headers.origin === 'https://app.avtryon' && !webClient(req) && typeof code === 'string' && code.length === 16) {
        const hash = digest(code);
        const entry = pending.get(hash);
        pending.delete(hash);
        const t = now();
        if (entry && entry.expires > t) {
          const token = transaction(db, () => {
            const valid = db.prepare(`SELECT 1 FROM login l JOIN account a ON a.id = l.account_id
              WHERE l.account_id = ? AND l.token_hash = ? AND l.verified = 1 AND l.expires_at > ? AND a.disabled_at IS NULL`)
              .get(entry.account, entry.login, t);
            return valid ? issueLogin(db, entry.account, t, true) : null;
          });
          if (token) return { token };
        }
      }
      return fail(reply, 400, 'UPDATE_REQUIRED', '请在 https://47.116.6.0/avtryon/app/ 登录，进入会员中心获取旧版桌面登录码，填到邀请码框');
    }
    const puzzle = typeof id === 'string' ? challenges.get(id) : undefined;
    if (typeof id === 'string') challenges.delete(id);
    if (!puzzle || puzzle.ip !== req.ip || puzzle.mode !== mode || puzzle.expires <= now()
      || typeof offset !== 'number' || !Number.isInteger(offset) || Math.abs(puzzle.offset - offset) > 4) {
      return fail(reply, 400, 'BAD_PUZZLE', '拼图未对齐或已过期，请重新拖动');
    }
    const success = (token: string) => loginReply(req, reply, token, body.remember === true);
    if (mode === 'invite') {
      const account = inviteAccount(db, code);
      if (account === null || db.prepare('SELECT 1 FROM account_credentials WHERE account_id = ?').get(account)) {
        return fail(reply, 401, 'BAD_CODE', '邀请码无效或已绑定，请使用账号登录');
      }
      return success(issueLogin(db, account, now()));
    }
    if (typeof username !== 'string' || !/^[A-Za-z0-9_]{4,32}$/.test(username)) {
      return fail(reply, 400, 'BAD_USERNAME', '账号需为 4–32 位字母、数字或下划线');
    }
    if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !password.trim()) {
      return fail(reply, 400, 'BAD_PASSWORD', '密码需为 12–128 位，不能全是空格');
    }
    if (!allow(`name:${username.toLowerCase()}`, 8)) return slowDown(reply);
    if (mode === 'bind') {
      const token = bind(db, code, username, await hashPassword(password), now());
      return token ? success(token) : fail(reply, 409, 'BIND_FAILED', '请检查邀请码是否有效、是否已绑定，或换个账号名');
    }
    const token = await passwordLogin(db, username, password, now);
    return token ? success(token) : fail(reply, 401, 'BAD_LOGIN', '账号或密码不正确，或账号已停用');
  });
}
