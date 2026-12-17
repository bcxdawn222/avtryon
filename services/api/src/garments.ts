import type { Garment } from './config.ts';
import { transaction, type Db } from './db.ts';

// User-uploaded garments (W4) and public catalog garments (W11).
// User ids use an "m" prefix (m1, m2, ...); catalog ids use a "c" prefix (c1, c2, ...).

export type GarmentKind = 'top' | 'bottom' | 'dress';

export type PublicCatalogGarment = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly kind: GarmentKind;
};

export type UserGarment = {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly kind: GarmentKind;
  readonly mine: true;
};

export const MAX_GARMENTS = 50;
export const MAX_GARMENT_NAME = 30;

type GarmentRow = { id: number; name: string; kind: GarmentKind; url: string };

const toGarment = (r: GarmentRow): UserGarment => ({
  id: `m${r.id}`,
  name: r.name,
  url: r.url,
  kind: r.kind,
  mine: true,
});

export function parseGarmentKind(value: unknown): GarmentKind | null {
  return value === 'top' || value === 'bottom' || value === 'dress' ? value : null;
}

export function parseGarmentName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const len = [...trimmed].length;
  return len >= 1 && len <= MAX_GARMENT_NAME ? trimmed : null;
}

export function parseGarmentId(raw: string): number | null {
  const match = /^m([1-9]\d*)$/.exec(raw);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

export function liveGarmentCount(db: Db, accountId: number): number {
  return (db.prepare('SELECT count(*) AS n FROM garment_image WHERE account_id = ? AND removed_at IS NULL')
    .get(accountId) as { n: number }).n;
}

export function addGarment(
  db: Db,
  accountId: number,
  input: { readonly name: string; readonly kind: GarmentKind; readonly url: string; readonly imageSha256: string; readonly now: number },
): UserGarment {
  const id = Number(db.prepare(`INSERT INTO garment_image (account_id, name, kind, url, image_sha256, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(accountId, input.name, input.kind, input.url, input.imageSha256, input.now).lastInsertRowid);
  return { id: `m${id}`, name: input.name, url: input.url, kind: input.kind, mine: true };
}

export function listGarments(db: Db, accountId: number): UserGarment[] {
  return (db.prepare(`SELECT id, name, kind, url FROM garment_image
    WHERE account_id = ? AND removed_at IS NULL ORDER BY created_at DESC, id DESC`).all(accountId) as GarmentRow[]).map(toGarment);
}

export function updateGarment(
  db: Db,
  accountId: number,
  id: number,
  patch: { readonly name?: string; readonly kind?: GarmentKind },
): UserGarment | null {
  const row = db.prepare('SELECT id, name, kind, url FROM garment_image WHERE id = ? AND account_id = ? AND removed_at IS NULL')
    .get(id, accountId) as GarmentRow | undefined;
  if (!row) return null;
  const name = patch.name ?? row.name;
  const kind = patch.kind ?? row.kind;
  db.prepare('UPDATE garment_image SET name = ?, kind = ? WHERE id = ? AND account_id = ? AND removed_at IS NULL')
    .run(name, kind, id, accountId);
  return toGarment({ ...row, name, kind });
}

export function removeGarment(db: Db, accountId: number, id: number, now: number): boolean {
  return db.prepare('UPDATE garment_image SET removed_at = ? WHERE id = ? AND account_id = ? AND removed_at IS NULL')
    .run(now, id, accountId).changes === 1;
}

/** Infers kind from a garment name, matching apps/ui promptFor. */
export function guessGarmentKind(name: string): GarmentKind {
  if (/连衣裙|连体|套装/.test(name)) return 'dress';
  if (/下装|裤子|裤装|半身裙/.test(name)) return 'bottom';
  return 'top';
}

/** Imports config.garments into catalog_garment once when the table is completely empty. */
export function seedCatalogGarments(db: Db, garments: readonly Garment[], now: number): number {
  if (garments.length === 0) return 0;
  return transaction(db, () => {
    const existing = (db.prepare('SELECT count(*) AS n FROM catalog_garment').get() as { n: number }).n;
    if (existing > 0) return 0;
    const insert = db.prepare(`INSERT INTO catalog_garment (name, kind, url, sort, enabled, created_at)
      VALUES (?, ?, ?, ?, 1, ?)`);
    for (let i = 0; i < garments.length; i += 1) {
      const g = garments[i]!;
      insert.run(g.name, guessGarmentKind(g.name), g.url, i, now);
    }
    return garments.length;
  });
}

export function listPublicCatalogGarments(db: Db): PublicCatalogGarment[] {
  const rows = db.prepare(`SELECT id, name, kind, url FROM catalog_garment
    WHERE enabled = 1 AND removed_at IS NULL ORDER BY sort ASC, id ASC`).all() as GarmentRow[];
  return rows.map((r) => ({ id: `c${r.id}`, name: r.name, url: r.url, kind: r.kind }));
}

export function hasCatalogGarmentUrl(db: Db, url: string): boolean {
  const row = db.prepare('SELECT 1 FROM catalog_garment WHERE url = ? AND enabled = 1 AND removed_at IS NULL LIMIT 1').get(url);
  return row !== undefined;
}

export function removeGarmentAny(db: Db, id: number, now: number): boolean {
  return db.prepare('UPDATE garment_image SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(now, id).changes === 1;
}

/** Whether url belongs to a live garment uploaded by this account. */
export function hasGarmentUrl(db: Db, accountId: number, url: string): boolean {
  const row = db.prepare('SELECT 1 FROM garment_image WHERE account_id = ? AND url = ? AND removed_at IS NULL LIMIT 1')
    .get(accountId, url);
  return row !== undefined;
}
