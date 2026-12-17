import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MIN_PASSWORD_LENGTH, type ChangePasswordRequest, type LoginRequest, type SetupRequest } from './contract.ts';
import { adminFail, type AdminDeps, type AdminGuard, type AdminIdentity } from './context.ts';
import { hashPassword, otpauthUrl, randomToken, tokenHash, verifyPassword, verifyTotp } from './crypto.ts';

const COOKIE_NAME = 'av_admin';
const COOKIE_PATH = '/avtryon/api/admin/';
const IDLE_MS = 12 * 60 * 60 * 1000;
const MAX_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_LIMIT = 5;
const DUMMY_PASSWORD_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

type SetupRow = { token_hash: string; name: string; totp_secret: string; expires_at: number; used_at: number | null };
type UserRow = { id: number; name: string; password_hash: string; totp_secret: string; last_login_at: number | null };
type SessionRow = { token_hash: string; admin_id: number; created_at: number; last_seen_at: number; name: string };
type RequestSession = { readonly identity: AdminIdentity; readonly tokenHash: string };

function cookieValue(req: FastifyRequest): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE_NAME) return rest.join('=') || null;
  }
  return null;
}

function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.header('Set-Cookie', `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Strict; Path=${COOKIE_PATH}`);
}

function clearSessionCookie(reply: FastifyReply): void {
  reply.header('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=${COOKIE_PATH}`);
}

const stringField = (value: unknown): string => typeof value === 'string' ? value : '';

export function createAdminAuth(deps: AdminDeps): AdminGuard & { register(app: FastifyInstance): void } {
  const { db, config, now } = deps;
  const requestSessions = new WeakMap<FastifyRequest, RequestSession>();
  const lastTotpStep = new Map<string, number>();

  const audit: AdminGuard['audit'] = (req, admin, action, target, detail = {}) => {
    db.prepare('INSERT INTO audit_log (at, admin_id, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now(), admin?.id ?? null, action, target, JSON.stringify(detail), req.ip);
  };

  const requireAdmin: AdminGuard['requireAdmin'] = async (req, reply) => {
    const token = cookieValue(req);
    const session = token
      ? db.prepare(`SELECT s.token_hash, s.admin_id, s.created_at, s.last_seen_at, u.name
          FROM admin_session s JOIN admin_user u ON u.id = s.admin_id WHERE s.token_hash = ?`)
        .get(tokenHash(token)) as SessionRow | undefined
      : undefined;
    const at = now();
    if (!session || at - session.last_seen_at >= IDLE_MS || at - session.created_at >= MAX_SESSION_MS) {
      if (session) db.prepare('DELETE FROM admin_session WHERE token_hash = ?').run(session.token_hash);
      clearSessionCookie(reply);
      return adminFail(reply, 401, 'NOT_SIGNED_IN', '请先登录后台') as never;

    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== config.adminOrigin) {
      return adminFail(reply, 403, 'BAD_ORIGIN', '请求来源不对') as never;

    }
    db.prepare('UPDATE admin_session SET last_seen_at = ? WHERE token_hash = ?').run(at, session.token_hash);
    requestSessions.set(req, { identity: { id: session.admin_id, name: session.name }, tokenHash: session.token_hash });
  };

  const adminOf: AdminGuard['adminOf'] = (req) => {
    const session = requestSessions.get(req);
    if (!session) throw new Error('adminOf called on a request requireAdmin did not let through');
    return session.identity;
  };

  const issueSession = (reply: FastifyReply, adminId: number, ip: string): void => {
    const token = randomToken();
    const at = now();
    db.prepare('INSERT INTO admin_session (token_hash, admin_id, created_at, last_seen_at, ip) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash(token), adminId, at, at, ip);
    setSessionCookie(reply, token);
  };

  return {
    requireAdmin,
    adminOf,
    audit,
    register(app) {
      app.addHook('onSend', async (req, reply) => {
        if (!req.url.startsWith('/api/admin/')) return;
        for (const header of ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Access-Control-Allow-Headers', 'Access-Control-Allow-Methods', 'Access-Control-Max-Age', 'Access-Control-Allow-Private-Network']) reply.removeHeader(header);
        reply.header('Cache-Control', 'no-store');
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('Referrer-Policy', 'no-referrer');
      });

      app.get('/api/admin/setup/:token', async (req, reply) => {
        const token = stringField((req.params as { token?: unknown }).token);
        const row = db.prepare('SELECT token_hash, name, totp_secret, expires_at, used_at FROM admin_setup WHERE token_hash = ?').get(tokenHash(token)) as SetupRow | undefined;
        if (!row || row.used_at !== null || row.expires_at <= now()) return adminFail(reply, 410, 'SETUP_GONE', '设置链接已失效');
        return { name: row.name, totpSecret: row.totp_secret, otpauthUrl: otpauthUrl(row.name, row.totp_secret), expiresAt: row.expires_at };
      });

      app.post('/api/admin/setup', async (req, reply) => {
        const body = (req.body ?? {}) as Partial<SetupRequest>;
        const token = stringField(body.token);
        const password = stringField(body.password);
        const code = stringField(body.totpCode);
        const row = db.prepare('SELECT token_hash, name, totp_secret, expires_at, used_at FROM admin_setup WHERE token_hash = ?').get(tokenHash(token)) as SetupRow | undefined;
        if (!row || row.used_at !== null || row.expires_at <= now()) return adminFail(reply, 410, 'SETUP_GONE', '设置链接已失效');
        if (password.length < MIN_PASSWORD_LENGTH) return adminFail(reply, 400, 'WEAK_PASSWORD', `密码至少 ${MIN_PASSWORD_LENGTH} 个字符`);
        if (!verifyTotp(row.totp_secret, code, now(), lastTotpStep)) return adminFail(reply, 400, 'BAD_TOTP', '验证码不对');
        if (db.prepare('SELECT 1 FROM admin_user WHERE name = ?').get(row.name)) return adminFail(reply, 409, 'ADMIN_EXISTS', '管理员已存在');
        const passwordHash = await hashPassword(password);
        const at = now();
        let adminId: number;
        db.exec('BEGIN IMMEDIATE');
        try {
          const used = db.prepare('UPDATE admin_setup SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?').run(at, row.token_hash, at);
          if (used.changes !== 1) {
            db.exec('ROLLBACK');
            return adminFail(reply, 410, 'SETUP_GONE', '设置链接已失效');
          }
          const result = db.prepare('INSERT INTO admin_user (name, password_hash, totp_secret, created_at) VALUES (?, ?, ?, ?)').run(row.name, passwordHash, row.totp_secret, at);
          adminId = Number(result.lastInsertRowid);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        const admin = { id: adminId, name: row.name };
        issueSession(reply, admin.id, req.ip);
        audit(req, admin, 'admin.setup', row.name);
        return { name: row.name, lastLoginAt: null };
      });

      app.post('/api/admin/login', async (req, reply) => {
        const body = (req.body ?? {}) as Partial<LoginRequest>;
        const name = stringField(body.name);
        const password = stringField(body.password);
        const code = stringField(body.totpCode);
        const at = now();
        db.prepare('DELETE FROM admin_login_fail WHERE at <= ?').run(at - LOGIN_WINDOW_MS);
        const failures = db.prepare('SELECT COUNT(*) AS count FROM admin_login_fail WHERE ip = ? AND at > ?').get(req.ip, at - LOGIN_WINDOW_MS) as { count: number };
        if (failures.count >= LOGIN_FAILURE_LIMIT) return adminFail(reply, 429, 'TOO_MANY_REQUESTS', '登录失败次数太多，请稍后再试');
        const user = db.prepare('SELECT id, name, password_hash, totp_secret, last_login_at FROM admin_user WHERE name = ?').get(name) as UserRow | undefined;
        const passwordOk = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
        const totpOk = user && passwordOk ? verifyTotp(user.totp_secret, code, at, lastTotpStep) : false;
        if (!user || !passwordOk || !totpOk) {
          db.prepare('INSERT INTO admin_login_fail (ip, at) VALUES (?, ?)').run(req.ip, at);
          audit(req, null, 'admin.login_failed', name);
          return adminFail(reply, 401, 'BAD_LOGIN', '名字、密码或验证码不对');
        }
        db.prepare('UPDATE admin_user SET last_login_at = ? WHERE id = ?').run(at, user.id);
        db.prepare('DELETE FROM admin_login_fail WHERE ip = ?').run(req.ip);
        issueSession(reply, user.id, req.ip);
        const admin = { id: user.id, name: user.name };
        audit(req, admin, 'admin.login', user.name);
        return { name: user.name, lastLoginAt: at };
      });

      app.post('/api/admin/logout', { preHandler: requireAdmin }, async (req, reply) => {
        const session = requestSessions.get(req)!;
        db.prepare('DELETE FROM admin_session WHERE token_hash = ?').run(session.tokenHash);
        clearSessionCookie(reply);
        audit(req, session.identity, 'admin.logout', session.identity.name);
        return { ok: true };
      });

      app.get('/api/admin/me', { preHandler: requireAdmin }, async (req) => {
        const admin = adminOf(req);
        const row = db.prepare('SELECT last_login_at FROM admin_user WHERE id = ?').get(admin.id) as { last_login_at: number | null };
        return { name: admin.name, lastLoginAt: row.last_login_at };
      });

      app.post('/api/admin/password', { preHandler: requireAdmin }, async (req, reply) => {
        const admin = adminOf(req);
        const session = requestSessions.get(req)!;
        const body = (req.body ?? {}) as Partial<ChangePasswordRequest>;
        const oldPassword = stringField(body.oldPassword);
        const newPassword = stringField(body.newPassword);
        const code = stringField(body.totpCode);
        if (newPassword.length < MIN_PASSWORD_LENGTH) return adminFail(reply, 400, 'WEAK_PASSWORD', `密码至少 ${MIN_PASSWORD_LENGTH} 个字符`);
        const user = db.prepare('SELECT id, name, password_hash, totp_secret, last_login_at FROM admin_user WHERE id = ?').get(admin.id) as UserRow;
        const passwordOk = await verifyPassword(oldPassword, user.password_hash);
        const totpOk = passwordOk && verifyTotp(user.totp_secret, code, now(), lastTotpStep);
        if (!passwordOk || !totpOk) return adminFail(reply, 401, 'BAD_CREDENTIALS', '旧密码或验证码不对');
        const nextHash = await hashPassword(newPassword);
        db.prepare('UPDATE admin_user SET password_hash = ? WHERE id = ?').run(nextHash, admin.id);
        db.prepare('DELETE FROM admin_session WHERE admin_id = ? AND token_hash <> ?').run(admin.id, session.tokenHash);
        audit(req, admin, 'admin.password', admin.name);
        return { ok: true };
      });
    },
  };
}
