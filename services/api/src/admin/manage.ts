import type { FastifyInstance } from 'fastify';
import { MAX_IMAGE_BYTES } from '../character.ts';
import { IMAGE_TYPES } from '../xmax.ts';
import type { AdminContext } from './context.ts';
import { registerAccountRoutes } from './manage-accounts.ts';
import { registerCatalogRoutes, registerCharacterRoutes } from './manage-catalog.ts';
import { registerCommerceRoutes } from './manage-commerce.ts';
import { registerOverviewRoutes } from './manage-overview.ts';
import { registerSessionRoutes } from './manage-sessions.ts';

// Admin management routes: overview, accounts, sessions, catalog garments and characters, plans, orders, redeem codes,
// user uploads, audit list, settings.
// Every route runs ctx.requireAdmin first (docs/plans/admin.md, contract.ts).

export function registerManage(app: FastifyInstance, ctx: AdminContext): void {
  for (const mime of Object.keys(IMAGE_TYPES)) {
    if (!app.hasContentTypeParser(mime)) {
      app.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => done(null, body));
    }
  }
  registerOverviewRoutes(app, ctx);
  registerAccountRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerCatalogRoutes(app, ctx);
  registerCharacterRoutes(app, ctx);
  registerCommerceRoutes(app, ctx);
}
