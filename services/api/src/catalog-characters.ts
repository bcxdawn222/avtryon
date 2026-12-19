import type { CharacterSeed } from './config.ts';
import { transaction, type Db } from './db.ts';

// Official character catalog (reference pictures for "become the person in a picture").
// Public ids use a "c" prefix (c1, c2, ...) so they never collide with numeric user-uploaded character ids.

export type PublicCatalogCharacter = {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly sort: number;
  readonly category?: string;
  readonly thumb?: string;
};

export type CatalogCharacterRow = {
  readonly id: number;
  readonly name: string;
  readonly prompt: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly sort: number;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly category: string;
  readonly thumb: string;
  readonly presetId: number | null;
};

export type RawCatalogCharacterRow = {
  id: number;
  name: string;
  prompt: string;
  url: string;
  width: number;
  height: number;
  bytes: number;
  sort: number;
  enabled: number;
  created_at: number;
  category: string;
  thumb: string;
  preset_id: number | null;
};

export const toCatalogCharacterRow = (r: RawCatalogCharacterRow): CatalogCharacterRow => ({
  id: r.id,
  name: r.name,
  prompt: r.prompt,
  url: r.url,
  width: r.width,
  height: r.height,
  bytes: r.bytes,
  sort: r.sort,
  enabled: r.enabled === 1,
  createdAt: r.created_at,
  category: r.category ?? 'role',
  thumb: r.thumb ?? '',
  presetId: r.preset_id ?? null,
});

export const CATALOG_CHARACTER_SELECT = `SELECT id, name, prompt, url, width, height, bytes, sort, enabled, created_at, category, thumb, preset_id
  FROM catalog_character`;

export const MAX_CHARACTER_NAME = 40;
export const MAX_CHARACTER_PROMPT = 2000;

export function parseCatalogCharacterId(raw: string): number | null {
  const match = /^c([1-9]\d*)$/.exec(raw);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

/** Imports config.characters into catalog_character once, when the table is completely empty. */
export function seedCatalogCharacters(db: Db, characters: readonly CharacterSeed[], now: number): number {
  if (characters.length === 0) return 0;
  return transaction(db, () => {
    const existing = (db.prepare('SELECT count(*) AS n FROM catalog_character').get() as { n: number }).n;
    if (existing > 0) return 0;
    const insert = db.prepare(`INSERT INTO catalog_character (name, prompt, url, width, height, bytes, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    for (let i = 0; i < characters.length; i += 1) {
      const c = characters[i]!;
      insert.run(c.name, c.prompt, c.url, c.width, c.height, c.bytes, i, now);
    }
    return characters.length;
  });
}

/** Asset paths stored in the catalog are relative; API responses and ticket hashes need an absolute URL. */
export function absoluteAssetUrl(raw: string, baseUrl: string): string {
  if (!raw.startsWith('/')) return raw;
  return `${baseUrl.replace(/\/+$/, '')}${raw}`;
}

export function listPublicCatalogCharacters(db: Db, baseUrl = ''): PublicCatalogCharacter[] {
  const rows = db.prepare(`${CATALOG_CHARACTER_SELECT}
    WHERE enabled = 1 AND removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as RawCatalogCharacterRow[];
  return rows.map((r) => ({
    id: `c${r.id}`,
    name: r.name,
    prompt: r.prompt,
    url: absoluteAssetUrl(r.url, baseUrl),
    width: r.width,
    height: r.height,
    bytes: r.bytes,
    sort: r.sort,
    ...(r.category && r.category !== 'role' ? { category: r.category } : {}),
    ...(r.thumb ? { thumb: absoluteAssetUrl(r.thumb, baseUrl) } : {}),
  }));
}

export type ResolvedCharacter = {
  readonly id: number;
  readonly url: string;
  readonly source: 'user' | 'catalog';
};

/**
 * One place resolves the `character` field of POST /api/ticket:
 * - a positive integer is this account's uploaded character_image id (existing behavior, always checked first);
 * - a "cN" string is an enabled, non-removed official catalog_character id.
 * Other values return null. Numeric ids never fall back to the catalog, so the two id spaces stay disjoint.
 */
export function resolveCharacter(db: Db, accountId: number, asked: unknown): ResolvedCharacter | null {
  if (typeof asked === 'number' && Number.isSafeInteger(asked) && asked > 0) {
    const row = db.prepare(`SELECT id, url FROM character_image
      WHERE id = ? AND account_id = ? AND url IS NOT NULL AND removed_at IS NULL`).get(asked, accountId) as { id: number; url: string } | undefined;
    return row ? { id: row.id, url: row.url, source: 'user' } : null;
  }
  if (typeof asked === 'string') {
    const id = parseCatalogCharacterId(asked);
    if (id === null) return null;
    const row = db.prepare(`SELECT id, url FROM catalog_character
      WHERE id = ? AND enabled = 1 AND removed_at IS NULL`).get(id) as { id: number; url: string } | undefined;
    return row ? { id: row.id, url: row.url, source: 'catalog' } : null;
  }
  return null;
}

// ---- Image dimensions (for uploaded catalog characters; JPG/PNG/WebP) -------------------------------------------

const startsWith = (bytes: Uint8Array, at: number, sig: readonly number[]) => sig.every((b, i) => bytes[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || !startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return null;
  const width = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
  const height = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    let marker = bytes[i + 1]!;
    while (marker === 0xff && i + 2 < bytes.length) {
      i += 1;
      marker = bytes[i + 1]!;
    }
    i += 2;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > bytes.length) return null;
    const len = (bytes[i]! << 8) | bytes[i + 1]!;
    if (len < 2 || i + len > bytes.length) return null;
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (len < 7 || i + 7 > bytes.length) return null;
      const height = (bytes[i + 3]! << 8) | bytes[i + 4]!;
      const width = (bytes[i + 5]! << 8) | bytes[i + 6]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += len;
  }
  return null;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 16 || !startsWith(bytes, 0, ascii('RIFF')) || !startsWith(bytes, 8, ascii('WEBP'))) return null;
  const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (fourcc === 'VP8X') {
    if (bytes.length < 30) return null;
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width, height };
  }
  if (fourcc === 'VP8 ') {
    if (bytes.length < 30) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
    const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (fourcc === 'VP8L') {
    if (bytes.length < 25) return null;
    if (bytes[20] !== 0x2f) return null;
    const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Reads the pixel size from the file header; null when the header is not one of the supported formats. */
export function imageSizeOf(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 12) return null;
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return pngSize(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes);
  if (startsWith(bytes, 0, ascii('RIFF')) && startsWith(bytes, 8, ascii('WEBP'))) return webpSize(bytes);
  return null;
}
