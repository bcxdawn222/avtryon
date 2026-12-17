import type { FastifyInstance } from 'fastify';
import { adminFail, type AdminContext } from './context.ts';

// Admin management routes: overview, accounts, sessions, catalog garments, user uploads, audit list, settings.
// W11 implements this file (docs/plans/admin.md, contract.ts). Every route runs ctx.requireAdmin first.

export function registerManage(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };
  const todo = async (_req: unknown, reply: Parameters<typeof adminFail>[0]) => adminFail(reply, 501, 'NOT_IMPLEMENTED', '还没做');
  app.get('/api/admin/overview', guarded, todo);
  app.get('/api/admin/accounts', guarded, todo);
  app.post('/api/admin/accounts', guarded, todo);
  app.patch('/api/admin/accounts/:id', guarded, todo);
  app.post('/api/admin/accounts/:id/adjust', guarded, todo);
  app.post('/api/admin/accounts/:id/reset-invite', guarded, todo);
  app.get('/api/admin/accounts/:id/sessions', guarded, todo);
  app.get('/api/admin/sessions', guarded, todo);
  app.post('/api/admin/sessions/:ticketId/revoke', guarded, todo);
  app.get('/api/admin/garments', guarded, todo);
  app.post('/api/admin/garments', guarded, todo);
  app.patch('/api/admin/garments/:id', guarded, todo);
  app.delete('/api/admin/garments/:id', guarded, todo);
  app.get('/api/admin/uploads', guarded, todo);
  app.delete('/api/admin/uploads/:kind/:id', guarded, todo);
  app.get('/api/admin/audit', guarded, todo);
  app.get('/api/admin/settings', guarded, todo);
}
