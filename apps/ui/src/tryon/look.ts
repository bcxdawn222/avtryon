import type { CatalogCharacter, Character, Garment, GarmentKind } from './api';
import { CHARACTER_PROMPT, promptFor } from './prompt';

// What the picture is changed into: a garment from the list, or a confirmed character picture (plan PR5d).

export type Look =
  | { readonly kind: 'garment'; readonly key: string; readonly name: string; readonly url: string; readonly garmentKind?: GarmentKind }
  | { readonly kind: 'character'; readonly key: string; readonly name: string; readonly url: string; readonly characterId: number | string; readonly prompt?: string; readonly thumb?: string };

export const garmentLook = (g: Garment): Look => ({
  kind: 'garment',
  key: `g:${g.id}`,
  name: g.name,
  url: g.url,
  ...(g.kind ? { garmentKind: g.kind } : {}),
});

export const characterLook = (c: Character | CatalogCharacter, name: string, prompt?: string, thumb?: string): Look => ({
  kind: 'character', key: `c:${c.id}`, name, url: c.url, characterId: c.id, ...(prompt ? { prompt } : {}),
  ...((thumb ?? ('thumb' in c ? c.thumb : undefined)) ? { thumb: thumb ?? ('thumb' in c ? c.thumb : undefined) } : {}),
});

export const promptOf = (look: Look): string => (look.kind === 'character' ? (look.prompt || CHARACTER_PROMPT) : promptFor(look.name, look.garmentKind));

/**
 * Garments share one try-on ticket; a character ticket is bound to its one picture (services/api relay check), so going
 * to a picture, or from one picture to another, needs a new ticket and so a new session.
 */
export const sameTicket = (a: Look, b: Look): boolean => a.kind === 'garment' && b.kind === 'garment';
