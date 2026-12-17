import type { FastifyInstance } from 'fastify';
import { adminFail, type AdminDeps, type AdminGuard } from './context.ts';

// Admin identity: setup link, password (scrypt) + TOTP login, session cookie, Origin check, login rate limit, audit,
// security headers. W10 implements this file (docs/plans/admin.md, contract.ts). Until then nobody gets in.

export function createAdminAuth(deps: AdminDeps): AdminGuard & { register(app: FastifyInstance): void } {
  void deps;
  return {
    async requireAdmin(_req, reply) {
      return adminFail(reply, 401, 'NOT_SIGNED_IN', '请先登录后台');
    },
    adminOf() {
      throw new Error('adminOf called on a request requireAdmin did not let through');
    },
    audit() {
      // W10
    },
    register(app) {
      const todo = async (_req: unknown, reply: Parameters<typeof adminFail>[0]) => adminFail(reply, 501, 'NOT_IMPLEMENTED', '还没做');
      app.get('/api/admin/setup/:token', todo);
      app.post('/api/admin/setup', todo);
      app.post('/api/admin/login', todo);
      app.post('/api/admin/logout', todo);
      app.get('/api/admin/me', todo);
      app.post('/api/admin/password', todo);
    },
  };
}
