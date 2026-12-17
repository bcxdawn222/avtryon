import type { FastifyInstance } from 'fastify';
import { createAdminAuth } from './auth.ts';
import type { AdminDeps } from './context.ts';
import { registerManage } from './manage.ts';

/** The admin backend under /api/admin (docs/plans/admin.md). Off unless ADMIN_ORIGIN is set. */
export function registerAdmin(app: FastifyInstance, deps: AdminDeps): void {
  if (!deps.config.adminOrigin) return;
  const auth = createAdminAuth(deps);
  auth.register(app);
  registerManage(app, { ...deps, ...auth });
}
