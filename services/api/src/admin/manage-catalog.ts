import type { FastifyInstance } from 'fastify';
import {
  CATALOG_CHARACTER_SELECT, imageSizeOf, MAX_CHARACTER_NAME, MAX_CHARACTER_PROMPT, toCatalogCharacterRow,
  type RawCatalogCharacterRow,
} from '../catalog-characters.ts';
import { imageTypeOf, MAX_IMAGE_BYTES, removeCharacterAny } from '../character.ts';
import { parseGarmentKind, parseGarmentName, removeGarmentAny } from '../garments.ts';
import { uploadImage, UpstreamError } from '../xmax.ts';
import { adminFail, type AdminContext, type AuditDetail } from './context.ts';
import type { CatalogCharacter, CatalogGarment, GarmentKind, UploadRow } from './contract.ts';
import { isPlainObject, parsePositiveInt } from './manage-accounts.ts';

const UPLOADS_LIMIT = 200;
const SORT_BOUND = 1_000_000;
const CHARACTER_INT_BOUND = 2_147_483_647;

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

// ---- catalog characters -------------------------------------------------------------------------------------------

function parseCharacterName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const len = [...trimmed].length;
  return len >= 1 && len <= MAX_CHARACTER_NAME ? trimmed : null;
}

function parseCharacterPrompt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return [...trimmed].length <= MAX_CHARACTER_PROMPT ? trimmed : null;
}

function parseCharacterUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= 1000 && /^https:\/\/[^\s]+$/.test(trimmed) ? trimmed : null;
}

function parseBoundedInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function parseCharacterSort(value: unknown): number | null {
  if (typeof value === 'number') return parseBoundedInt(value, -SORT_BOUND, SORT_BOUND);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= -SORT_BOUND && n <= SORT_BOUND ? n : null;
  }
  return null;
}

export function registerCharacterRoutes(app: FastifyInstance, ctx: AdminContext): void {
  const guarded = { preHandler: ctx.requireAdmin };
  const nextSort = () => (ctx.db.prepare('SELECT COALESCE(MAX(sort) + 1, 0) AS next FROM catalog_character WHERE removed_at IS NULL')
    .get() as { next: number }).next;

  app.get('/api/admin/characters', guarded, async (): Promise<CatalogCharacter[]> => {
    const rows = ctx.db.prepare(`${CATALOG_CHARACTER_SELECT} WHERE removed_at IS NULL ORDER BY sort ASC, id ASC`)
      .all() as RawCatalogCharacterRow[];
    return rows.map(toCatalogCharacterRow);
  });

  app.post('/api/admin/characters', { bodyLimit: MAX_IMAGE_BYTES, preHandler: ctx.requireAdmin }, async (req, reply): Promise<CatalogCharacter | ReturnType<typeof adminFail>> => {
    if (Buffer.isBuffer(req.body)) {
      const query = req.query as { name?: unknown; prompt?: unknown; sort?: unknown };
      const name = parseCharacterName(query.name);
      if (!name) return adminFail(reply, 400, 'BAD_CHARACTER_NAME', `角色名称需要 1 到 ${MAX_CHARACTER_NAME} 个字`);
      const prompt = query.prompt === undefined ? '' : parseCharacterPrompt(query.prompt);
      if (prompt === null) return adminFail(reply, 400, 'BAD_CHARACTER_PROMPT', `提示词不能超过 ${MAX_CHARACTER_PROMPT} 个字`);
      const image = req.body;
      const type = imageTypeOf(image, String(req.headers['content-type'] ?? ''));
      if (!type) return adminFail(reply, 415, 'UNSUPPORTED_IMAGE', '只支持 JPG、PNG、WebP 图片');
      const size = imageSizeOf(image);
      if (!size) return adminFail(reply, 415, 'UNSUPPORTED_IMAGE', '图片来源格式无法识别');
      let sort: number | undefined;
      if (query.sort !== undefined && query.sort !== '') {
        const parsed = parseCharacterSort(query.sort);
        if (parsed === null) return adminFail(reply, 400, 'BAD_SORT', '排序必须是整数');
        sort = parsed;
      }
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
      const row = ctx.db.prepare(`INSERT INTO catalog_character (name, prompt, url, width, height, bytes, sort, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) RETURNING id, name, prompt, url, width, height, bytes, sort, enabled, created_at`)
        .get(name, prompt, url, size.width, size.height, image.byteLength, sort ?? nextSort(), createdAt) as RawCatalogCharacterRow;
      ctx.audit(req, ctx.adminOf(req), 'character.create', String(row.id), {
        name, width: size.width, height: size.height, bytes: image.byteLength,
      });
      return toCatalogCharacterRow(row);
    }

    const body = req.body;
    if (!isPlainObject(body)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const allowed = ['name', 'prompt', 'url', 'width', 'height', 'bytes', 'sort', 'enabled'];
    if (!Object.keys(body).every((k) => allowed.includes(k))) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const name = parseCharacterName(body.name);
    if (!name) return adminFail(reply, 400, 'BAD_CHARACTER_NAME', `角色名称需要 1 到 ${MAX_CHARACTER_NAME} 个字`);
    const prompt = body.prompt === undefined ? '' : parseCharacterPrompt(body.prompt);
    if (prompt === null) return adminFail(reply, 400, 'BAD_CHARACTER_PROMPT', `提示词不能超过 ${MAX_CHARACTER_PROMPT} 个字`);
    const url = parseCharacterUrl(body.url);
    if (!url) return adminFail(reply, 400, 'BAD_CHARACTER_URL', '角色图片需要使用 https 链接');
    const width = body.width === undefined ? 0 : parseBoundedInt(body.width, 0, CHARACTER_INT_BOUND);
    const height = body.height === undefined ? 0 : parseBoundedInt(body.height, 0, CHARACTER_INT_BOUND);
    const bytes = body.bytes === undefined ? 0 : parseBoundedInt(body.bytes, 0, CHARACTER_INT_BOUND);
    if (width === null || height === null || bytes === null) return adminFail(reply, 400, 'BAD_CHARACTER_SIZE', '宽高和字节数必须是非负整数');
    const sort = body.sort === undefined ? undefined : parseCharacterSort(body.sort);
    if (body.sort !== undefined && sort === null) return adminFail(reply, 400, 'BAD_SORT', '排序必须是整数');
    let enabled = true;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
      enabled = body.enabled;
    }
    const createdAt = ctx.now();
    const row = ctx.db.prepare(`INSERT INTO catalog_character (name, prompt, url, width, height, bytes, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, name, prompt, url, width, height, bytes, sort, enabled, created_at`)
      .get(name, prompt, url, width, height, bytes, sort ?? nextSort(), enabled ? 1 : 0, createdAt) as RawCatalogCharacterRow;
    ctx.audit(req, ctx.adminOf(req), 'character.create', String(row.id), { name, width, height, bytes });
    return toCatalogCharacterRow(row);
  });

  app.patch('/api/admin/characters/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这个角色');
    const body = req.body;
    if (!isPlainObject(body)) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const allowed = ['name', 'prompt', 'url', 'width', 'height', 'bytes', 'sort', 'enabled'];
    const keys = Object.keys(body);
    if (keys.length === 0 || !keys.every((k) => allowed.includes(k))) return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    const cur = ctx.db.prepare(`${CATALOG_CHARACTER_SELECT} WHERE id = ? AND removed_at IS NULL`).get(id) as RawCatalogCharacterRow | undefined;
    if (!cur) return adminFail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这个角色');

    let name: string | undefined;
    let prompt: string | undefined;
    let url: string | undefined;
    let width: number | undefined;
    let height: number | undefined;
    let bytes: number | undefined;
    let sort: number | undefined;
    let enabled: boolean | undefined;
    if ('name' in body && body.name !== undefined) {
      const parsed = parseCharacterName(body.name);
      if (!parsed) return adminFail(reply, 400, 'BAD_CHARACTER_NAME', `角色名称需要 1 到 ${MAX_CHARACTER_NAME} 个字`);
      name = parsed;
    }
    if ('prompt' in body && body.prompt !== undefined) {
      const parsed = parseCharacterPrompt(body.prompt);
      if (parsed === null) return adminFail(reply, 400, 'BAD_CHARACTER_PROMPT', `提示词不能超过 ${MAX_CHARACTER_PROMPT} 个字`);
      prompt = parsed;
    }
    if ('url' in body && body.url !== undefined) {
      const parsed = parseCharacterUrl(body.url);
      if (!parsed) return adminFail(reply, 400, 'BAD_CHARACTER_URL', '角色图片需要使用 https 链接');
      url = parsed;
    }
    if ('width' in body && body.width !== undefined) {
      const parsed = parseBoundedInt(body.width, 0, CHARACTER_INT_BOUND);
      if (parsed === null) return adminFail(reply, 400, 'BAD_CHARACTER_SIZE', '宽高和字节数必须是非负整数');
      width = parsed;
    }
    if ('height' in body && body.height !== undefined) {
      const parsed = parseBoundedInt(body.height, 0, CHARACTER_INT_BOUND);
      if (parsed === null) return adminFail(reply, 400, 'BAD_CHARACTER_SIZE', '宽高和字节数必须是非负整数');
      height = parsed;
    }
    if ('bytes' in body && body.bytes !== undefined) {
      const parsed = parseBoundedInt(body.bytes, 0, CHARACTER_INT_BOUND);
      if (parsed === null) return adminFail(reply, 400, 'BAD_CHARACTER_SIZE', '宽高和字节数必须是非负整数');
      bytes = parsed;
    }
    if ('sort' in body && body.sort !== undefined) {
      const parsed = parseCharacterSort(body.sort);
      if (parsed === null) return adminFail(reply, 400, 'BAD_SORT', '排序必须是整数');
      sort = parsed;
    }
    if ('enabled' in body && body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
      enabled = body.enabled;
    }
    if (name === undefined && prompt === undefined && url === undefined && width === undefined && height === undefined &&
      bytes === undefined && sort === undefined && enabled === undefined) {
      return adminFail(reply, 400, 'BAD_REQUEST', '参数不正确');
    }
    const next = {
      name: name ?? cur.name,
      prompt: prompt ?? cur.prompt,
      url: url ?? cur.url,
      width: width ?? cur.width,
      height: height ?? cur.height,
      bytes: bytes ?? cur.bytes,
      sort: sort ?? cur.sort,
      enabled: enabled === undefined ? cur.enabled : enabled ? 1 : 0,
    };
    ctx.db.prepare(`UPDATE catalog_character SET name = ?, prompt = ?, url = ?, width = ?, height = ?, bytes = ?, sort = ?, enabled = ?
      WHERE id = ? AND removed_at IS NULL`)
      .run(next.name, next.prompt, next.url, next.width, next.height, next.bytes, next.sort, next.enabled, id);
    const detail: Record<string, string | number | boolean | null> = {};
    if (name !== undefined) {
      detail.prevName = cur.name;
      detail.name = next.name;
    }
    if (prompt !== undefined) detail.promptChanged = true;
    if (url !== undefined) detail.url = next.url;
    if (width !== undefined) detail.width = next.width;
    if (height !== undefined) detail.height = next.height;
    if (bytes !== undefined) detail.bytes = next.bytes;
    if (sort !== undefined) detail.sort = next.sort;
    if (enabled !== undefined) detail.enabled = enabled;
    ctx.audit(req, ctx.adminOf(req), 'character.update', String(id), detail as AuditDetail);
    return toCatalogCharacterRow({ ...cur, ...next });
  });

  app.delete('/api/admin/characters/:id', guarded, async (req, reply) => {
    const id = parsePositiveInt((req.params as { id: string }).id);
    if (id === null) return adminFail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这个角色');
    const cur = ctx.db.prepare('SELECT name FROM catalog_character WHERE id = ? AND removed_at IS NULL')
      .get(id) as { name: string } | undefined;
    if (!cur) return adminFail(reply, 404, 'NO_SUCH_CHARACTER', '找不到这个角色');
    ctx.db.prepare('UPDATE catalog_character SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(ctx.now(), id);
    ctx.audit(req, ctx.adminOf(req), 'character.delete', String(id), { name: cur.name });
    return { ok: true as const };
  });
}
