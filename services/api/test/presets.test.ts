import { inviteLogin, puzzle } from './login-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccount } from '../src/accounts.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { presetEntries } from '../src/presets.ts';

// The 37 images captured from New Live's catalog are bundled, seeded once, listed by category and served locally.

test('bundled presets: seeded once, listed with categories/prompts and served as images', async () => {
  const db = openDb(':memory:');
  const config = loadConfig({
    TICKET_SECRET: 's'.repeat(32), ALLOWED_ORIGINS: 'https://app.avtryon',
    XMAX_API_KEY: 'uk-test', XMAX_API_BASE: 'https://up.example/v1',
  });
  const now = 1_800_000_000_000;
  const fakeFetch = (async (url: string) => url.endsWith('/temporary-api-key')
    ? new Response(JSON.stringify({ success: true, code: 200, data: { status: 'active', pointsLimit: 600, remainingPoints: 600, temporaryApiKey: 'tk-temp', expireTimestamp: Math.floor(now / 1000) + 900 } }), { status: 200 })
    : new Response('{}', { status: 200 })) as typeof fetch;
  const app = buildApp({ puzzle, config, db, fetchImpl: fakeFetch, now: () => now });
  const account = createAccount(db, 'owner', 3_600_000, now);
  const login = await inviteLogin(app, account.inviteCode);
  const h = { authorization: `Bearer ${login.json().token}` };

  const entries = presetEntries();
  assert.equal(entries.length, 37);
  const first = await app.inject({ method: 'GET', url: '/api/catalog/characters', headers: h });
  assert.equal(first.statusCode, 200);
  const catalog = first.json() as { id: string; name: string; prompt: string; url: string; category?: string; thumb?: string }[];
  assert.equal(catalog.length, 37);
  assert.equal(catalog[0]!.category, undefined, 'role is the default and omitted');
  assert.equal(catalog.filter((c) => c.category === 'outfit').length, 13);
  assert.equal(catalog.filter((c) => c.category === 'style').length, 2);
  assert.equal(catalog.filter((c) => c.category === 'general').length, 2);
  assert.equal(catalog.filter((c) => c.category === 'role_male').length, 2);
  assert.ok(catalog.some((c) => c.prompt.includes('下装')));
  const outfit = catalog.find((c) => c.name === 'clothx_image8');
  assert.ok(outfit);
  assert.match(outfit.url, /^https?:\/\/.+\/api\/presets\/36\/image$/);
  assert.match(outfit.thumb ?? '', /\/api\/presets\/36\/thumb\.jpg$/);

  for (const [id, mime, signature] of [[54, 'image/jpeg', 'ffd8ff'], [63, 'image/png', '89504e47'], [36, 'image/png', '89504e47']] as const) {
    const image = await app.inject({ method: 'GET', url: `/api/presets/${id}/image` });
    assert.equal(image.statusCode, 200);
    assert.equal(image.rawPayload.length, entries.find(entry => entry.id === id)?.size);
    assert.ok(image.rawPayload.toString('hex', 0, 4).startsWith(signature));
    assert.equal(image.headers['content-type'], mime, `preset ${id}`);
  }
  const thumb = await app.inject({ method: 'GET', url: '/api/presets/36/thumb.jpg' });
  assert.equal(thumb.statusCode, 200);
  assert.ok(thumb.rawPayload.length > 100);
  assert.equal((await app.inject({ method: 'GET', url: '/api/presets/999/image' })).statusCode, 404);

  // A bundled preset resolves through cN and yields a character-scoped ticket.
  const ticket = await app.inject({
    method: 'POST', url: '/api/ticket', headers: { ...h, 'content-type': 'application/json' },
    payload: JSON.stringify({ character: outfit.id }),
  });
  assert.equal(ticket.statusCode, 200);
  assert.equal(ticket.json().scope, 'character');

  // Re-building the app does not duplicate the bundled rows.
  buildApp({ puzzle, config, db, fetchImpl: fakeFetch, now: () => now });
  assert.equal((db.prepare('SELECT count(*) AS n FROM catalog_character WHERE preset_id IS NOT NULL').get() as { n: number }).n, 37);
});
