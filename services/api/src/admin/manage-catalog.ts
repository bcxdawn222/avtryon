import type { FastifyInstance } from 'fastify';
import { imageTypeOf, MAX_IMAGE_BYTES, removeCharacterAny } from '../character.ts';
import { parseGarmentKind, parseGarmentName, removeGarmentAny } from '../garments.ts';
import { uploadImage, UpstreamError } from '../xmax.ts';
import { adminFail, type AdminContext, type AuditDetail } from './context.ts';
import type { CatalogGarment, GarmentKind, UploadRow } from './contract.ts';
import { isPlainObject, parsePositiveInt } from './manage-accounts.ts';

const UPLOADS_LIMIT = 200;
const SORT_BOUND = 1_000_000;

type RawCatalogRow = {
  id: number;
  name: string;
  kind: GarmentKind;
  url: string;
  sort: number;
  enabled: number;
  created_at: number;
};

type RawUploadRow = {
  kind: 'garment' | 'character';
  id: number;
  account_id: number;
  account_name: string;
  name: string;
  url: string;
  created_at: number;
  removed_at: number | null;
};

const toCatalogGarment = (r: RawCatalogRow): CatalogGarment => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  url: r.url,
  sort: r.sort,
  enabled: r.enabled === 1,
  createdAt: r.created_at,
});

const toUploadRow = (r: RawUploadRow): UploadRow => ({
  kind: r.kind,
  id: r.id,
  accountId: r.account_id,
  accountName: r.account_name,
  name: r.name,
  url: r.url,
  createdAt: r.created_at,
  removed: r.removed_at !== null,
});

export function registerCatalogRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };

  app.get('/api/admin/garments', guarded, async (): Promise<CatalogGarment[]> => {
    const rows = ctx.db.prepare(`SELECT id, name, kind, url, sort, enabled, created_at
      FROM catalog_garment WHERE removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as RawCatalogRow[];
    return rows.map(toCatalogGarment);
  });

  app.post('/api/admin/garments', { bodyLimit: MAX_IMAGE_BYTES, preHandler: ctx.requireAdmin }, async (req, reply) => {
    const query = req.query as { name?: unknown; kind?: unknown };
    const name = parseGarmentName(query.name);
    if (!name) return adminFail(reply, 400, 'BAD_GARMENT_NAME', '衣服名字需要 1 到 30 个字');
    const kind = parseGarmentKind(query.kind);
    if (!kind) return adminFail(reply, 400, 'BAD_GARMENT_KIND', '衣服类型只能选上衣、下装或连衣裙');
    const image = req.body;
    const type = Buffer.isBuffer(image) ? imageTypeOf(image, String(req.headers['content-type'] ?? '')) : null;
    if (!type || !Buffer.isBuffer(image)) return adminFail(reply, 415, 'UNSUPPORTED_IMAGE', '只支持 JPG、PNG、WebP 图片');
    if (!ctx.config.xmax.apiKey || !ctx.config.xmax.apiBase) {
      return adminFail(reply, 503, 'ENGINE_NOT_CONFIGURED', '换装服务还没配置');
    }
    let url: string;
    try {
      url = await uploadImage(ctx.config, ctx.fetchImpl, ctx.now(), image, type);
    } catch (error) {
      if (error instanceof UpstreamError) return adminFail(reply, 502, 'UPLOAD_FAILED', '图片上传失败，请重试');
      throw error;
    }
    const createdAt = ctx.now();
    const nextSort = (ctx.db.prepare('SELECT COALESCE(MAX(sort) + 1, 0) AS next FROM catalog_garment WHERE removed_at IS NULL')
      .get() as { next: number }).next;
    const row = ctx.db.prepare(`INSERT INTO catalog_garment (name, kind, url, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, 1, ?) RETURNING id, name, kind, url, sort, enabled, created_at`)
      .get(name, kind, url, nextSort, createdAt) as RawCatalogRow;
    ctx.audit(req, ctx.adminOf(req), 'garment.create', String(row.id), { name, kind });
    return toCatalogGarment(row);
  });

  app.patch('/api/admin/garments/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    const body = req.body;
    if (!isPlainObject(body)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const keys = Object.keys(body);
    if (keys.length === 0 || !keys.every((k) => k === 'name' || k === 'kind' || k === 'sort' || k === 'enabled')) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    let name: string | undefined;
    let kind: GarmentKind | undefined;
    let sort: number | undefined;
    let enabled: boolean | undefined;
    if ('name' in body && body.name !== undefined) {
      const parsed = parseGarmentName(body.name);
      if (!parsed) return adminFail(reply, 400, 'BAD_GARMENT_NAME', '衣服名字需要 1 到 30 个字');
      name = parsed;
    }
    if ('kind' in body && body.kind !== undefined) {
      const parsed = parseGarmentKind(body.kind);
      if (!parsed) return adminFail(reply, 400, 'BAD_GARMENT_KIND', '衣服类型只能选上衣、下装或连衣裙');
      kind = parsed;
    }
    if ('sort' in body && body.sort !== undefined) {
      if (typeof body.sort !== 'number' || !Number.isSafeInteger(body.sort) || body.sort < -SORT_BOUND || body.sort > SORT_BOUND) {
        return adminFail(reply, 400, 'BAD_REQUEST', '排序必须是整数');
      }
      sort = body.sort;
    }
    if ('enabled' in body && body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
      enabled = body.enabled;
    }
    if (name === undefined && kind === undefined && sort === undefined && enabled === undefined) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }

    const cur = ctx.db.prepare(`SELECT id, name, kind, url, sort, enabled, created_at
      FROM catalog_garment WHERE id = ? AND removed_at IS NULL`).get(id) as RawCatalogRow | undefined;
    if (!cur) return adminFail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');

    const nextName = name ?? cur.name;
    const nextKind = kind ?? cur.kind;
    const nextSort = sort ?? cur.sort;
    const nextEnabled = enabled === undefined ? cur.enabled : enabled ? 1 : 0;
    ctx.db.prepare('UPDATE catalog_garment SET name = ?, kind = ?, sort = ?, enabled = ? WHERE id = ? AND removed_at IS NULL')
      .run(nextName, nextKind, nextSort, nextEnabled, id);

    const detail: Record<string, string | number | boolean | null> = {};
    if (name !== undefined) {
      detail.prevName = cur.name;
      detail.name = nextName;
    }
    if (kind !== undefined) detail.kind = nextKind;
    if (sort !== undefined) detail.sort = nextSort;
    if (enabled !== undefined) detail.enabled = enabled;
    ctx.audit(req, ctx.adminOf(req), 'garment.update', String(id), detail as AuditDetail);
    return toCatalogGarment({ ...cur, name: nextName, kind: nextKind, sort: nextSort, enabled: nextEnabled });
  });

  app.delete('/api/admin/garments/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    const cur = ctx.db.prepare('SELECT name FROM catalog_garment WHERE id = ? AND removed_at IS NULL')
      .get(id) as { name: string } | undefined;
    if (!cur) return adminFail(reply, 404, 'NO_SUCH_GARMENT', '找不到这件衣服');
    ctx.db.prepare('UPDATE catalog_garment SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(ctx.now(), id);
    ctx.audit(req, ctx.adminOf(req), 'garment.delete', String(id), { name: cur.name });
    return { ok: true as const };
  });

  app.get('/api/admin/uploads', guarded, async (req, reply): Promise<UploadRow[] | ReturnType<typeof adminFail>> => {
    const query = req.query as { accountId?: unknown; kind?: unknown; removed?: unknown };
    let accountId: number | null = null;
    if (query.accountId !== undefined && query.accountId !== '') {
      accountId = parsePositiveInt(query.accountId);
      if (accountId === null) return adminFail(reply, 400, 'BAD_REQUEST', '账号编号不正确');
    }
    let kind: 'garment' | 'character' | null = null;
    if (query.kind !== undefined && query.kind !== '') {
      if (query.kind !== 'garment' && query.kind !== 'character') return adminFail(reply, 400, 'BAD_REQUEST', '类型只能是 garment 或 character');
      kind = query.kind;
    }
    let removed: '0' | '1' | null = null;
    if (query.removed !== undefined && query.removed !== '') {
      if (query.removed !== '0' && query.removed !== '1') return adminFail(reply, 400, 'BAD_REQUEST', 'removed 只能是 0 或 1');
      removed = query.removed;
    }

    const parts: string[] = [];
    if (kind === null || kind === 'garment') {
      parts.push(`SELECT 'garment' AS kind, g.id, g.account_id, a.name AS account_name, g.name, g.url, g.created_at, g.removed_at
        FROM garment_image g JOIN account a ON a.id = g.account_id`);
    }
    if (kind === null || kind === 'character') {
      parts.push(`SELECT 'character' AS kind, c.id, c.account_id, a.name AS account_name, ('人物图 #' || c.id) AS name, c.url,
        COALESCE(c.uploaded_at, c.created_at) AS created_at, c.removed_at
        FROM character_image c JOIN account a ON a.id = c.account_id WHERE c.url IS NOT NULL`);
    }

    const where: string[] = [];
    const params: (string | number)[] = [];
    if (accountId !== null) {
      where.push('u.account_id = ?');
      params.push(accountId);
    }
    if (removed === '0') where.push('u.removed_at IS NULL');
    else if (removed === '1') where.push('u.removed_at IS NOT NULL');

    const sql = `SELECT * FROM (${parts.join(' UNION ALL ')}) u${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
      ORDER BY u.created_at DESC, u.id DESC LIMIT ?`;
    params.push(UPLOADS_LIMIT);
    const rows = ctx.db.prepare(sql).all(...params) as RawUploadRow[];
    return rows.map(toUploadRow);
  });

  app.delete('/api/admin/uploads/:kind/:id', guarded, async (req, reply) => {
    const params = req.params as { kind: string; id: string };
    if (params.kind !== 'garment' && params.kind !== 'character') {
      return adminFail(reply, 400, 'BAD_REQUEST', '类型只能是 garment 或 character');
    }
    const id = parsePositiveInt(params.id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_UPLOAD', '找不到这个上传记录');
    const removed = params.kind === 'garment'
      ? removeGarmentAny(ctx.db, id, ctx.now())
      : removeCharacterAny(ctx.db, id, ctx.now());
    if (!removed) return adminFail(reply, 404, 'NO_SUCH_UPLOAD', '找不到这个上传记录');
    ctx.audit(req, ctx.adminOf(req), 'upload.remove', `${params.kind}:${id}`, { kind: params.kind, id });
    return { ok: true as const };
  });
}
