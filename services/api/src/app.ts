import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { accountFor, login } from './accounts.ts';
import { registerAdmin } from './admin/index.ts';
import { sqliteBook } from './book.ts';
import {
  characterUrl, imageTypeOf, listCharacters, liveCount, markUploaded, MAX_CHARACTERS, MAX_IMAGE_BYTES, recordImage, removeCharacter,
  sha256Hex,
} from './character.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import {
  addGarment, hasCatalogGarmentUrl, hasGarmentUrl, listGarments, listPublicCatalogGarments, liveGarmentCount, MAX_GARMENTS,
  parseGarmentId, parseGarmentKind, parseGarmentName, removeGarment, seedCatalogGarments, updateGarment, type GarmentKind,
} from './garments.ts';
import { createForwarder, type Endpoint } from './proxy.ts';
import { newTicketId, sealTicket, type Scope } from './ticket.ts';
import { listUsageSessions } from './usage.ts';
import { IMAGE_TYPES, issueTemporaryKey, uploadImage, UpstreamError } from './xmax.ts';

export type AppDeps = {
  readonly config: Config;
  readonly db: Db;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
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

export function buildApp({ config, db, fetchImpl, now, sleep, logger = false }: AppDeps) {
  // Behind nginx every socket is 127.0.0.1; rate limits must count the client nginx forwards, and only from it.
  const app = Fastify({ logger, bodyLimit: 64 * 1024, trustProxy: config.trustProxy.length ? [...config.trustProxy] : false });
  seedCatalogGarments(db, config.garments, now());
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
  const loginLimit = limiter(10, 60_000, now);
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
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/admin/')) return;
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

  app.post('/api/login', async (req, reply) => {
    if (!loginLimit(req.ip)) return fail(reply, 429, 'TOO_MANY_REQUESTS', '试得太频繁，请一分钟后再试');
    const token = login(db, (req.body as { code?: unknown } | undefined)?.code, now());
    return token ? { token } : fail(reply, 401, 'BAD_CODE', '邀请码不对');
  });

  const signedIn = (req: FastifyRequest) => accountFor(db, req.headers.authorization, now());
  const notSignedIn = (reply: FastifyReply) => fail(reply, 401, 'NOT_SIGNED_IN', '请先登录');

  app.get('/api/me', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return { name: account.name, balanceMs: account.balanceMs };
  });

  app.get('/api/me/usage', async (req, reply) => {
    const account = signedIn(req);
    if (!account) return notSignedIn(reply);
    return { balanceMs: account.balanceMs, sessions: listUsageSessions(db, account.id) };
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
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (liveGarmentCount(db, account.id) >= MAX_GARMENTS) return fail(reply, 409, 'TOO_MANY_GARMENTS', `最多存 ${MAX_GARMENTS} 件衣服，先删掉不用的`);
    if (!garmentUploadLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '上传太频繁，请稍后再试');
    try {
      const url = await uploadImage(config, fetchImpl, now(), image, type);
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
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (liveCount(db, account.id) >= MAX_CHARACTERS) return fail(reply, 409, 'TOO_MANY_CHARACTERS', `最多存 ${MAX_CHARACTERS} 张人物图，先删掉不用的`);
    if (!uploadLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '上传太频繁，请稍后再试');
    const id = recordImage(db, account.id, sha256Hex(image), now());
    try {
      const url = await uploadImage(config, fetchImpl, now(), image, type);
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
    const asked = (req.body as { character?: unknown } | undefined)?.character;
    let scope: Scope = 'tryon';
    let refHash: string | null = null;
    if (asked !== undefined) {
      const url = typeof asked === 'number' && Number.isSafeInteger(asked) ? characterUrl(db, account.id, asked) : null;
      if (!url) return fail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这张人物图');
      scope = 'character';
      refHash = sha256Hex(url);
    }
    if (account.balanceMs <= 0) return fail(reply, 402, 'TIME_EXHAUSTED', '时长用完了');
    if (!config.xmax.apiKey || !config.xmax.apiBase) return fail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    if (!ticketLimit(String(account.id))) return fail(reply, 429, 'TOO_MANY_REQUESTS', '取凭证太频繁，请稍后再试');
    try {
      const { key, expiresAt } = await issueTemporaryKey(config, fetchImpl, now());
      const ticket = sealTicket(config.ticketSecret, { key, accountId: account.id, expiresAt, model: config.xmax.model, id: newTicketId(), scope, refHash });
      return { ticket, expiresAt, model: config.xmax.model, scope };
    } catch (error) {
      if (error instanceof UpstreamError) return fail(reply, 502, 'ENGINE_UNAVAILABLE', '换装服务暂时不可用');
      throw error;
    }
  });

  const proxy = (endpoint: Endpoint) => async (req: FastifyRequest, reply: FastifyReply) => {
    const res = await forward({ endpoint, token: req.headers['x-api-key'], sessionId: (req.params as { id?: string }).id, body: req.body });
    return reply.code(res.status).send(res.body);
  };
  registerAdmin(app, { config, db, fetchImpl, now });

  app.post('/api/rt/session', proxy('session'));
  app.put('/api/rt/session/:id/heartbeat', proxy('heartbeat'));
  app.delete('/api/rt/session/:id', proxy('close'));
  app.post('/api/rt/client-event/relay', proxy('relay'));

  return app;
}
