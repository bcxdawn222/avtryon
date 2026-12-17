import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import type { AuditAction } from './contract.ts';

// What the admin routes share. auth.ts implements the identity half (requireAdmin, adminOf, audit); manage.ts only
// uses it, so its tests pass a fake. See docs/plans/admin.md.

export type AdminIdentity = { readonly id: number; readonly name: string };

export type AuditDetail = Readonly<Record<string, string | number | boolean | null>>;

export type AdminDeps = {
  readonly config: Config;
  readonly db: Db;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
};

export type AdminGuard = {
  /**
   * Fastify preHandler for every admin route except setup, login and me. Replies 401 unless a live admin session
   * cookie is present, 403 when a request that changes something (not GET/HEAD) has an Origin other than
   * config.adminOrigin, and refreshes the session's last_seen_at.
   */
  requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void>;
  /** The admin requireAdmin let through; throws when called on a request it did not. */
  adminOf(req: FastifyRequest): AdminIdentity;
  /** One audit row; detail holds plain facts and never a secret. admin is null for failed logins. */
  audit(req: FastifyRequest, admin: AdminIdentity | null, action: AuditAction, target: string, detail?: AuditDetail): void;
};

export type AdminContext = AdminDeps & AdminGuard;

export const adminFail = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ success: false, code, message });
