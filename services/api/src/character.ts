import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import type { ImageType } from './xmax.ts';

// Pictures for "become the person in a picture" (plan PR5d). Compliance section 6: each picture is confirmed on its
// own before upload, and the confirmation (picture hash, statement version, time) is kept. The statement lives here
// only; its version follows its text, so changing a word asks everyone to confirm again.

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

export const STATEMENT_TEXT =
  '我确认：这张图里是我本人、我原创或虚构的形象，或者我已经取得图中本人的同意。换成图中人物后的画面会一直带「AI 合成」标识，我不会用它冒充他人。';
export const STATEMENT_VERSION = `c1-${sha256Hex(STATEMENT_TEXT).slice(0, 12)}`;

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CHARACTERS = 20;

export type Character = { readonly id: number; readonly url: string; readonly createdAt: number };

const startsWith = (bytes: Uint8Array, at: number, sig: readonly number[]) => sig.every((b, i) => bytes[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** The declared type, when the file header agrees with it. */
export function imageTypeOf(bytes: Uint8Array, contentType: string): ImageType | null {
  const declared = contentType.split(';')[0]!.trim().toLowerCase();
  if (bytes.length < 12) return null;
  if (declared === 'image/jpeg' && startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (declared === 'image/png' && startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (declared === 'image/webp' && startsWith(bytes, 0, ascii('RIFF')) && startsWith(bytes, 8, ascii('WEBP'))) return 'image/webp';
  return null;
}

export function liveCount(db: Db, accountId: number): number {
  return (db.prepare('SELECT count(*) AS n FROM character_image WHERE account_id = ? AND url IS NOT NULL AND removed_at IS NULL')
    .get(accountId) as { n: number }).n;
}

/** Written before the upload starts. */
export function recordConfirmation(db: Db, accountId: number, imageSha256: string, statementVersion: string, now: number): number {
  return Number(db.prepare(`INSERT INTO character_image (account_id, image_sha256, statement_version, confirmed_at)
    VALUES (?, ?, ?, ?)`).run(accountId, imageSha256, statementVersion, now).lastInsertRowid);
}

export function markUploaded(db: Db, id: number, url: string, now: number): void {
  db.prepare('UPDATE character_image SET url = ?, uploaded_at = ? WHERE id = ?').run(url, now, id);
}

export function listCharacters(db: Db, accountId: number): Character[] {
  return (db.prepare(`SELECT id, url, uploaded_at FROM character_image
    WHERE account_id = ? AND url IS NOT NULL AND removed_at IS NULL ORDER BY id DESC`).all(accountId) as { id: number; url: string; uploaded_at: number }[])
    .map((r) => ({ id: r.id, url: r.url, createdAt: r.uploaded_at }));
}

/** The picture's URL when it is this account's and still listed. */
export function characterUrl(db: Db, accountId: number, id: number): string | null {
  const row = db.prepare('SELECT url FROM character_image WHERE id = ? AND account_id = ? AND url IS NOT NULL AND removed_at IS NULL')
    .get(id, accountId) as { url: string } | undefined;
  return row?.url ?? null;
}

/** Takes it off the list; the confirmation record stays. The COS object is not deleted (known limit, plan PR5d). */
export function removeCharacter(db: Db, accountId: number, id: number, now: number): boolean {
  return db.prepare('UPDATE character_image SET removed_at = ? WHERE id = ? AND account_id = ? AND removed_at IS NULL')
    .run(now, id, accountId).changes === 1;
}
