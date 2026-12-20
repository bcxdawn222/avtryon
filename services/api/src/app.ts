import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createReadStream, openAsBlob } from 'node:fs';
import { accountFor, loginHash } from './accounts.ts';
import { registerAdmin } from './admin/index.ts';
import { canSpend, sqliteBook, stopPending } from './book.ts';
import { absoluteAssetUrl, listPublicCatalogCharacters, resolveCharacter, seedCatalogCharacters } from './catalog-characters.ts';
import {
  imageTypeOf, listCharacters, liveCount, markUploaded, MAX_CHARACTERS, MAX_IMAGE_BYTES, recordImage, removeCharacter, sha256Hex,
} from './character.ts';
import { redeemCode } from './codes.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import {
  addGarment, hasCatalogGarmentUrl, hasGarmentUrl, listGarments, listPublicCatalogGarments, liveGarmentCount, MAX_GARMENTS,
  parseGarmentId, parseGarmentKind, parseGarmentName, removeGarment, seedCatalogGarments, updateGarment, type GarmentKind,
} from './garments.ts';
import { authorization, trustedRequest, webClient } from './session-auth.ts';
import { registerLogin } from './login.ts';
import type { makePuzzle } from './puzzle.ts';
import { cancelOrder, createOrder, getAccountOrder, listAccountOrders } from './orders.ts';
import { getPlan, listPublicPlans, seedPlans } from './plans.ts';
import { presetImagePath, seedBuiltinPresets } from './presets.ts';
import { createForwarder, type Endpoint } from './proxy.ts';
import { closeAccountSessions, listAccountSessions } from './rt-sessions.ts';
import { newTicketId, sealTicket, type Scope } from './ticket.ts';
import { listUsageSessions } from './usage.ts';
import { listLedger, parsePageQuery } from './wallet.ts';
import { IMAGE_TYPES, issueTemporaryKey, terminalCredit, uploadImage, UpstreamError } from './xmax.ts';

export type AppDeps = {
  readonly config: Config;
  readonly db: Db;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  readonly puzzle?: typeof makePuzzle;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly logger?: boolean | { readonly level: string; readonly stream: { write(line: string): void } };
};

/** Fixed-window counter per key. */
function limiter(limit: number, windowMs: number, now: () => number) {
  const hits = new Map<string, { start: number; count: number }>();
  return (key: string): boolean => {
    const t = now();
    const h = hits.get(key);
    if (!h || t - h.start >= windowMs) {
      hits.set(key, { start: t, count: 1 });
      return true;
    }
    h.count += 1;
    return h.count <= limit;
  };
}

const fail = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ success: false, code, message });

/** Absolute origin for catalog image URLs and their ticket hashes; a bundled preset must be fetched by Xmax too. */
const originOf = (req: FastifyRequest, fallbackPort: number, publicBase = ''): string =>
  publicBase || `${req.protocol}://${req.headers.host ?? `127.0.0.1:${fallbackPort}`}`;

export function buildApp({ config, db, fetchImpl, now, sleep, puzzle, logger = false }: AppDeps) {
  // Behind nginx every socket is 127.0.0.1; rate limits must count the client nginx forwards, and only from it.
  const app = Fastify({ logger, logController: new Fastify.LogController({ disableRequestLogging: true }), bodyLimit: 64 * 1024, trustProxy: config.trustProxy.length ? [...config.trustProxy] : false });
  const startedAt = now();
  seedCatalogGarments(db, config.garments, startedAt);
  seedCatalogCharacters(db, config.characters, startedAt);
  if (config.seedPresets) seedBuiltinPresets(db, startedAt);
  seedPlans(db, startedAt);
  const book = sqliteBook(db);
  const forward = createForwarder({
    config,
    book,
    fetchImpl,
    now,
    sleep,
    warn: (message) => app.log.warn(message),
    garmentAllowed: (accountId, url) => hasCatalogGarmentUrl(db, url) || hasGarmentUrl(db, accountId, url),
  });
  let monitor: ReturnType<typeof setInterval> | undefined;
  app.addHook('onReady', async () => {
    monitor = setInterval(() => forward.enforce(), 1000);
    monitor.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(monitor);
    forward.enforce(true);
    await forward.idle();
  });
  const webOrigin = config.publicBase.startsWith('https://') ? new URL(config.publicBase).origin : '';
  const redeemLimit = limiter(10, 60_000, now);
  const orderLimit = limiter(10, 60_000, now);
  const ticketLimit = limiter(6, 60_000, now);
  const uploadLimit = limiter(10, 60 * 60_000, now);
  const garmentUploadLimit = limiter(30, 60 * 60_000, now);

  // The SDK sends DELETE and PUT with a JSON content type and no body.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = String(body);
    if (!text.trim()) return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(Object.assign(new Error('bad JSON'), { statusCode: 400 }), undefined);
    }
  });

  // A character picture arrives as the request body itself.
  app.addContentTypeParser(Object.keys(IMAGE_TYPES), { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => done(null, body));

  // Only the listed pages may call. The bundled page is https://app.avtryon, the API may be on loopback, so Chromium
  // asks for private network access in the preflight.
  // This label only detects a cookie replaced by another tab. It grants no access on its own.
  const pageSession = (req: FastifyRequest) => sha256Hex(`page:${loginHash(authorization(req))}`);
  app.addHook('onRequest', async (req, reply) => {
    if (req.routeOptions.url?.startsWith('/api/admin/')) return;
    if (!trustedRequest(req, webOrigin)) return fail(reply, 403, 'BAD_ORIGIN', '请求来源不对');
    const label = req.headers['x-mira-page'];
    const route = req.routeOptions.url;
    const paid = req.method === 'POST' && (route === '/api/ticket' || route === '/api/characters' || route === '/api/garments');
    if (webClient(req) && (label !== undefined || paid) && label !== pageSession(req)) {
      return fail(reply, 401, 'SESSION_CHANGED', '登录已变更，请刷新页面后重新确认账号');
    }
    const origin = req.headers.origin;
    if (typeof origin === 'string' && config.allowedOrigins.includes(origin)) {
      reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE')
          .header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Api-Key, X-Platform, X-SDK-Version')
          .header('Access-Control-Max-Age', '600');
        if (req.headers['access-control-request-private-network'] === 'true') reply.header('Access-Control-Allow-Private-Network', 'true');
        return reply.code(204).send();
      }
    } else if (req.method === 'OPTIONS') {
      return reply.code(403).send();
    }
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/version', async () => ({
    version: process.env.AVTRYON_LATEST_VERSION || '0.1.0',
    url: process.env.AVTRYON_UPDATE_URL || '',
    sha256: process.env.AVTRYON_UPDATE_SHA256 || '',
    notes: (process.env.AVTRYON_UPDATE_NOTES || '').split('|').map((s) => s.trim()).filter(Boolean),
    force: process.env.AVTRYON_UPDATE_FORCE === '1',
  }));

  registerLogin(app, db, now, puzzle);

  const signedIn = (req: FastifyRequest) => accountFor(db, authorization(req), now());
  const notSignedIn = (reply: FastifyReply) => fail(reply, 401, 'NOT_SIGNED_IN', '请先登录');

  // Recheck between the STS request and the actual cloud upload.
  const uploadFor = (req: FastifyRequest, accountId: number): typeof fetch => (url, init) => {
    if (signedIn(req)?.id !== accountId || !canSpend(db, accountId, now())) throw new UpstreamError('upload no longer allowed');
    return fetchImpl(url, init);
  };

  app.get('/api/me', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return { name: account.name, balanceMs: account.balanceMs, ...(webClient(req) && { pageSession: pageSession(req) }) };
  });

  app.get('/api/me/usage', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return { balanceMs: account.balanceMs, sessions: listUsageSessions(db, account.id), ...(stopPending(db, account.id) && { stopPending: true }) };
  });

  app.get('/api/me/ledger', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const paging = parsePageQuery(req.query as { page?: unknown; pageSize?: unknown });
    if (!paging) return fail(reply, 400, 'BAD_REQUEST', 'page 和 pageSize 必须是正整数');
    return listLedger(db, account.id, paging.page, paging.pageSize);
  });

  // Official character catalog: reusable reference pictures for "become the person in a picture".
  app.get('/api/catalog/characters', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return listPublicCatalogCharacters(db, originOf(req, config.port, config.publicBase));
  });

  const enabledPreset = db.prepare('SELECT 1 FROM catalog_character WHERE preset_id = ? AND enabled = 1 AND removed_at IS NULL');
  // Bundled official presets: originals for try-on, thumbnails for the library grid. Public because <img> and Xmax
  // fetch them without the app's Bearer token.
  app.get('/api/presets/:id/image', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const file = enabledPreset.get(id) && presetImagePath(id);
    if (!file) return fail(reply, 404, 'NO_SUCH_PRESET', '找不到这张官方素材');
    // The bundled originals use .jpg filenames for both JPEG and PNG. Keep the original bytes and stream them.
    const image = await openAsBlob(file);
    const header = await image.slice(0, 12).bytes();
    const type = imageTypeOf(header, 'image/png') ?? imageTypeOf(header, 'image/jpeg');
    if (!type) return fail(reply, 500, 'INVALID_PRESET', '官方素材格式错误');
    return reply.type(type).header('Cache-Control', 'public, max-age=86400').send(image.stream());
  });
  app.get('/api/presets/:id/thumb.jpg', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const file = enabledPreset.get(id) && presetImagePath(id, true);
    if (!file) return fail(reply, 404, 'NO_SUCH_PRESET', '找不到这张官方素材');
    return reply.type('image/jpeg').header('Cache-Control', 'public, max-age=86400').send(createReadStream(file));
  });

  app.get('/api/plans', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return listPublicPlans(db);
  });

  app.post('/api/redeem', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    if (!redeemLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '兑换太频繁，请稍后再试');
    const outcome = redeemCode(db, account.id, (req.body as { code?: unknown } | undefined)?.code, now());
    if (!outcome.ok) return fail(reply, outcome.status, outcome.code, outcome.message);
    return { creditedMs: outcome.creditedMs, balanceMs: outcome.balanceMs, codeId: outcome.codeId };
  });

  app.post('/api/orders', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const raw = (req.body as { planId?: unknown } | undefined)?.planId;
    const planId = typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
      ? raw
      : typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
    if (planId === null || !Number.isSafeInteger(planId)) return fail(reply, 400, 'BAD_PLAN', '请选择套餐');
    const plan = getPlan(db, planId);
    if (!plan || !plan.enabled) return fail(reply, 404, 'NO_SUCH_PLAN', '套餐不存在或已下架');
    if (!orderLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '下单太频繁，请稍后再试');
    const order = createOrder(db, account.id, plan, now());
    return { orderNo: order.orderNo, amountCents: order.amountCents, creditsMs: order.creditsMs, status: order.status };
  });

  app.get('/api/orders', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const paging = parsePageQuery(req.query as { page?: unknown; pageSize?: unknown });
    if (!paging) return fail(reply, 400, 'BAD_REQUEST', 'page 和 pageSize 必须是正整数');
    return listAccountOrders(db, account.id, paging.page, paging.pageSize);
  });

  app.get('/api/orders/:orderNo', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const order = getAccountOrder(db, account.id, (req.params as { orderNo: string }).orderNo);
    if (!order) return fail(reply, 404, 'NO_SUCH_ORDER', '找不到这个订单');
    return order;
  });

  app.post('/api/orders/:orderNo/cancel', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const outcome = cancelOrder(db, account.id, (req.params as { orderNo: string }).orderNo, now());
    if (!outcome.ok) {
      if (outcome.reason === 'not_found') return fail(reply, 404, 'NO_SUCH_ORDER', '找不到这个订单');
      if (outcome.reason === 'paid') return fail(reply, 409, 'ORDER_PAID', '订单已确认收款，不能取消');
      return fail(reply, 409, 'ORDER_CANCELLED', '订单已取消');
    }
    return outcome.order;
  });

  app.get('/api/garments', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return [...listPublicCatalogGarments(db), ...listGarments(db, account.id)];
  });

  app.post('/api/garments', { bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const query = req.query as { name?: unknown; kind?: unknown };
    const name = parseGarmentName(query.name);
    if (!name) return fail(reply, 400, 'BAD_GARMENT_NAME', '衣服名字需要 1 到 30 个字');
    const kind = parseGarmentKind(query.kind);
    if (!kind) return fail(reply, 400, 'BAD_GARMENT_KIND', '衣服类型只能选上衣、下装或连衣裙');
    const image = req.body;
    const type = Buffer.isBuffer(image) ? imageTypeOf(image, String(req.headers['content-type'] ?? '')) : null;
    if (!type || !Buffer.isBuffer(image)) return fail(reply, 415, 'UNSUPPORTED_IMAGE', '只支持 JPG、PNG、WebP 图片');
    if (!canSpend(db, account.id, now())) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (liveGarmentCount(db, account.id) >= MAX_GARMENTS) return fail(reply, 409, 'TOO_MANY_GARMENTS', `最多存 ${MAX_GARMENTS} 件衣服，先删掉不用的`);
    if (!garmentUploadLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '上传太频繁，请稍后再试');
    try {
      const url = await uploadImage(config, uploadFor(req, account.id), now(), image, type);
      if (!signedIn(req)) return notSignedIn(reply);
      if (liveGarmentCount(db, account.id) >= MAX_GARMENTS) return fail(reply, 409, 'TOO_MANY_GARMENTS', '衣服数量已达上限');
      return addGarment(db, account.id, { name, kind, url, imageSha256: sha256Hex(image), now: now() });
    } catch (error) {
      if (error instanceof UpstreamError) return fail(reply, 502, 'UPLOAD_FAILED', '图片上传失败，请重试');
      throw error;
    }
  });

  app.patch('/api/garments/:id', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const body = req.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const record = body as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0 || !keys.every((k) => k === 'name' || k === 'kind')) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    let name: string | undefined;
    let kind: GarmentKind | undefined;
    if ('name' in record && record.name !== undefined) {
      const parsed = parseGarmentName(record.name);
      if (!parsed) return fail(reply, 400, 'BAD_GARMENT_NAME', '衣服名字需要 1 到 30 个字');
      name = parsed;
    }
    if ('kind' in record && record.kind !== undefined) {
      const parsed = parseGarmentKind(record.kind);
      if (!parsed) return fail(reply, 400, 'BAD_GARMENT_KIND', '衣服类型只能选上衣、下装或连衣裙');
      kind = parsed;
    }
    if (name === undefined && kind === undefined) return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const id = parseGarmentId((req.params as { id: string }).id);
    if (id === null) return fail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    const updated = updateGarment(db, account.id, id, { name, kind });
    if (!updated) return fail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    return updated;
  });

  app.delete('/api/garments/:id', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const id = parseGarmentId((req.params as { id: string }).id);
    if (id === null || !removeGarment(db, account.id, id, now())) return fail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    return { ok: true };
  });

  // Become the person in a picture (plan PR5d).
  app.get('/api/characters', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return listCharacters(db, account.id);
  });

  app.post('/api/characters', { bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const image = req.body;
    const type = Buffer.isBuffer(image) ? imageTypeOf(image, String(req.headers['content-type'] ?? '')) : null;
    if (!type || !Buffer.isBuffer(image)) return fail(reply, 415, 'UNSUPPORTED_IMAGE', '只支持 JPG、PNG、WebP 图片');
    if (!canSpend(db, account.id, now())) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (liveCount(db, account.id) >= MAX_CHARACTERS) return fail(reply, 409, 'TOO_MANY_CHARACTERS', `最多存 ${MAX_CHARACTERS} 张人物图，先删掉不用的`);
    if (!uploadLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '上传太频繁，请稍后再试');
    const id = recordImage(db, account.id, sha256Hex(image), now());
    try {
      const url = await uploadImage(config, uploadFor(req, account.id), now(), image, type);
      if (!signedIn(req)) return notSignedIn(reply);
      if (liveCount(db, account.id) >= MAX_CHARACTERS) return fail(reply, 409, 'TOO_MANY_CHARACTERS', '人物图数量已达上限');
      markUploaded(db, id, url, now());
      return { id, url, createdAt: now() };
    } catch (error) {
      if (error instanceof UpstreamError) return fail(reply, 502, 'UPLOAD_FAILED', '图片上传失败，请重试');
      throw error;
    }
  });

  app.delete('/api/characters/:id', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const id = Number((req.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || !removeCharacter(db, account.id, id, now())) return fail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这张人物图');
    return { ok: true };
  });

  app.post('/api/ticket', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    // { character: id } asks for a ticket bound to that picture; no body is a try-on ticket.
    const body = req.body;
    if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'character'))) {
      return fail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    if (config.xmax.model !== 'x2.1') return fail(reply, 503, 'UNPRICED_MODEL', '当前规格未开放');
    const asked = body && typeof body === 'object' && 'character' in body ? body.character : undefined;
    let scope: Scope = 'tryon';
    let refHash: string | null = null;
    if (asked !== undefined) {
      // Number: this account's uploaded character_image id. "cN" string: an enabled official catalog character.
      const resolved = resolveCharacter(db, account.id, asked);
      if (!resolved) return fail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这张人物图');
      scope = 'character';
      refHash = sha256Hex(absoluteAssetUrl(resolved.url, originOf(req, config.port, config.publicBase)));
    }
    if (!canSpend(db, account.id, now())) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (!ticketLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '取凭证太频繁，请稍后再试');
    // A known session can be reconciled after a restart, without storing its temporary key.
    const cleanup = forward.enforce(false, account.id);
    if (cleanup) await cleanup;
    book.sweep(now());
    const pending = db.prepare(`SELECT ticket_id, xmax_session_id FROM session
      WHERE account_id = ? AND state = 'closed' AND stop_pending = 1 LIMIT 1`).get(account.id);
    if (pending && typeof pending.xmax_session_id === 'string' && typeof pending.ticket_id === 'string') {
      const credit = await terminalCredit(config, fetchImpl, pending.xmax_session_id);
      if (credit !== null) db.prepare(`UPDATE session SET stop_pending = 0, upstream_credit = ?
        WHERE ticket_id = ? AND account_id = ? AND xmax_session_id = ? AND state = 'closed'`).run(credit, pending.ticket_id, account.id, pending.xmax_session_id);
    }
    if (stopPending(db, account.id)) return fail(reply, 409, 'STOP_PENDING', '上一场关停待确认，请稍后再试');
    if (cleanup || pending) {
      if (!signedIn(req)) return notSignedIn(reply);
      if (!canSpend(db, account.id, now())) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
    }
    try {
      const { key, expiresAt: upstreamExpiry } = await issueTemporaryKey(config, fetchImpl, now());
      const expiresAt = Math.min(upstreamExpiry, account.expiresAt);
      if (!signedIn(req)) return notSignedIn(reply);
      if (expiresAt <= now()) throw new UpstreamError('expired temporary key');
      if (!canSpend(db, account.id, now())) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
      if (stopPending(db, account.id)) return fail(reply, 409, 'STOP_PENDING', '上一场关停待确认，请稍后再试');
      const id = newTicketId();
      const ticket = sealTicket(config.ticketSecret, { key, accountId: account.id, expiresAt, model: config.xmax.model, id, scope, refHash });
      db.prepare('DELETE FROM rt_grant WHERE expires_at < ?').run(now() - 60_000);
      db.prepare('INSERT INTO rt_grant (ticket_id, login_hash, expires_at, web, character_id) VALUES (?, ?, ?, ?, ?)')
        .run(id, loginHash(authorization(req)), expiresAt, webClient(req) ? 1 : 0, typeof asked === 'number' || typeof asked === 'string' ? asked : null);
      return { ticket, expiresAt, model: config.xmax.model, scope };
    } catch (error) {
      if (error instanceof UpstreamError) return fail(reply, 502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
      throw error;
    }
  });

  const proxy = (endpoint: Endpoint) => async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = authorization(req);
    const res = await forward({ endpoint, login: auth === undefined ? undefined : loginHash(auth), token: req.headers['x-api-key'], sessionId: (req.params as { id?: string }).id, body: req.body });
    return reply.code(res.status).send(res.body);
  };
  registerAdmin(app, { config, db, fetchImpl, now });

  // The current account's unsettled sessions (for the client's legacy-session cleanup).
  app.get('/api/rt/sessions', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const raw = (req.query as { status?: unknown }).status;
    if (raw !== undefined && raw !== '' && raw !== 'open' && raw !== 'claimed') {
      return fail(reply, 400, 'BAD_REQUEST', 'status 只能是 open 或 claimed');
    }
    return listAccountSessions(db, account.id, now(), raw === 'open' || raw === 'claimed' ? raw : undefined);
  });

  app.post('/api/rt/sessions/close-stale', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    const closed = closeAccountSessions(db, account.id, now(), loginHash(authorization(req)));
    return { closed: closed.length };
  });

  app.post('/api/rt/session', proxy('session'));
  app.put('/api/rt/session/:id/heartbeat', proxy('heartbeat'));
  app.delete('/api/rt/session/:id', proxy('close'));
  app.post('/api/rt/client-event/relay', proxy('relay'));

  return app;
}
