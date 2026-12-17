import type { Db } from './db.ts';

// User-uploaded garments (W4): each account may store up to 50 own items alongside config garments.
// Public ids use an "m" prefix (m1, m2, ...) so they stay distinct from configured garments (g1, g2, ...).

export type GarmentKind = 'top' | 'bottom' | 'dress';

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

/** Whether url belongs to a live garment uploaded by this account. */
export function hasGarmentUrl(db: Db, accountId: number, url: string): boolean {
  const row = db.prepare('SELECT 1 FROM garment_image WHERE account_id = ? AND url = ? AND removed_at IS NULL LIMIT 1')
    .get(accountId, url);
  return row !== undefined;
}
