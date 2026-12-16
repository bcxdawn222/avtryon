import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newTicketId, openTicket, sealTicket, type Ticket } from '../src/ticket.ts';

const SECRET = 'a'.repeat(32);
const ticket: Ticket = { key: 'tk-temporary', accountId: 7, expiresAt: 1_000_000, model: 'x2.1', id: newTicketId(), scope: 'tryon', refHash: null };
const HASH = 'a'.repeat(64);

test('a sealed ticket opens to the same fields and does not show the key', () => {
  const token = sealTicket(SECRET, ticket);
  assert.ok(token.startsWith('av1.'));
  assert.ok(!token.includes('tk-temporary'));
  assert.deepEqual(openTicket(SECRET, token, 999_999), { ok: true, ticket });
});

test('any changed byte, another secret, or garbage is forged', () => {
  const token = sealTicket(SECRET, ticket);
  const flipped = token.slice(0, -2) + (token.at(-2) === 'A' ? 'B' : 'A') + token.at(-1);
  for (const bad of [flipped, sealTicket('b'.repeat(32), ticket), 'av1.', 'av1.!!', 'rt1.abc', '', 42, null, 'av1.' + 'A'.repeat(5000)]) {
    assert.deepEqual(openTicket(SECRET, bad, 0), { ok: false, reason: 'forged' }, String(bad).slice(0, 20));
  }
});

test('expiry, with grace only when asked for', () => {
  const token = sealTicket(SECRET, ticket);
  assert.deepEqual(openTicket(SECRET, token, 1_000_001), { ok: false, reason: 'expired' });
  assert.equal(openTicket(SECRET, token, 1_050_000, 60_000).ok, true);
  assert.deepEqual(openTicket(SECRET, token, 1_060_001, 60_000), { ok: false, reason: 'expired' });
});

test('sealing refuses an invalid ticket', () => {
  assert.throws(() => sealTicket(SECRET, { ...ticket, key: '' }));
  assert.throws(() => sealTicket(SECRET, { ...ticket, accountId: 0 }));
  assert.throws(() => sealTicket(SECRET, { ...ticket, id: 'short' }));
  assert.throws(() => sealTicket(SECRET, { ...ticket, scope: 'character', refHash: null }), 'a character ticket names its picture');
  assert.throws(() => sealTicket(SECRET, { ...ticket, scope: 'character', refHash: 'not-a-hash' }));
  assert.throws(() => sealTicket(SECRET, { ...ticket, refHash: HASH }), 'a tryon ticket names none');
});

test('a character ticket keeps its scope and picture hash', () => {
  const character: Ticket = { ...ticket, scope: 'character', refHash: HASH };
  assert.deepEqual(openTicket(SECRET, sealTicket(SECRET, character), 0), { ok: true, ticket: character });
});
