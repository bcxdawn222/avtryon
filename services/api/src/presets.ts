import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transaction, type Db } from './db.ts';

// The 37 presets captured from New Live's public catalog (images, titles, per-image prompts and categories).
// They are bundled under services/api/assets/presets and served by the public /api/presets/:id routes.

export type PresetEntry = {
  readonly id: number;
  readonly category: string;
  readonly title: string;
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly size: number;
};

type Manifest = {
  readonly version: number;
  readonly categories: readonly {
    readonly key: string;
    readonly label: string;
    readonly prompt: string;
    readonly images: readonly { id: number; title: string; prompt: string; width: number; height: number; size: number }[];
  }[];
};

const ASSET_DIR = fileURLToPath(new URL('../assets/presets/', import.meta.url));
export const PRESET_ASSET_DIR = ASSET_DIR;
const MANIFEST_PATH = `${ASSET_DIR}presets.json`;

let cached: { entries: PresetEntry[]; ids: Set<string> } | null = null;

function load(): { entries: PresetEntry[]; ids: Set<string> } {
  if (cached) return cached;
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
  const entries: PresetEntry[] = [];
  for (const category of manifest.categories) {
    for (const image of category.images) {
      entries.push({
        id: image.id,
        category: category.key,
        title: image.title || `素材 ${image.id}`,
        prompt: image.prompt || category.prompt || '',
        width: image.width,
        height: image.height,
        size: image.size,
      });
    }
  }
  cached = { entries, ids: new Set(entries.map((e) => String(e.id))) };
  return cached;
}

export const presetEntries = (): readonly PresetEntry[] => load().entries;
export const isPresetId = (id: string): boolean => load().ids.has(id);

/** Absolute path of a bundled original or thumbnail; null when the id is not one of the captured presets. */
export function presetImagePath(id: string, thumb = false): string | null {
  if (!isPresetId(id)) return null;
  const path = thumb ? `${ASSET_DIR}thumbs/${id}.jpg` : `${ASSET_DIR}${id}.jpg`;
  return existsSync(path) ? path : null;
}

/**
 * Inserts the bundled presets once (rows with preset_id). Existing env/admin catalog rows stay untouched.
 * Names use the captured title, prompts are per image, and sort puts the imported set after custom seeds.
 */
export function seedBuiltinPresets(db: Db, now: number): number {
  const entries = presetEntries();
  return transaction(db, () => {
    const existing = (db.prepare('SELECT count(*) AS n FROM catalog_character WHERE preset_id IS NOT NULL').get() as { n: number }).n;
    if (existing > 0) return 0;
    const insert = db.prepare(`INSERT INTO catalog_character
      (name, prompt, url, width, height, bytes, sort, enabled, created_at, category, thumb, preset_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`);
    for (let i = 0; i < entries.length; i += 1) {
      const p = entries[i]!;
      insert.run(
        p.title, p.prompt, `/api/presets/${p.id}/image`, p.width, p.height, p.size, 1000 + i, now,
        p.category, `/api/presets/${p.id}/thumb.jpg`, p.id,
      );
    }
    return entries.length;
  });
}
