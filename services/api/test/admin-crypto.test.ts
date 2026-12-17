import assert from 'node:assert/strict';
import test from 'node:test';
import { base32Encode, hashPassword, matchingTotpStep, randomToken, tokenHash, totpCode, verifyPassword } from '../src/admin/crypto.ts';

test('scrypt password hashes use the required parameters and verify safely', async () => {
  const stored = await hashPassword('correct horse battery staple');
  const [kind, n, r, p, salt, hash] = stored.split('$');
  assert.equal(kind, 'scrypt');
  assert.equal(n, String(2 ** 15));
  assert.equal(r, '8');
  assert.equal(p, '1');
  assert.equal(Buffer.from(salt!, 'base64').length, 32);
  assert.equal(Buffer.from(hash!, 'base64').length, 32);
  assert.equal(await verifyPassword('correct horse battery staple', stored), true);
  assert.equal(await verifyPassword('wrong password', stored), false);
});

test('tokens are 32 random bytes in base64url form and only sha256 is stored', () => {
  const token = randomToken();
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.match(tokenHash(token), /^[0-9a-f]{64}$/);
  assert.notEqual(tokenHash(token), token);
});

test('RFC 6238 appendix B SHA1 vectors', () => {
  const secret = Buffer.from('12345678901234567890', 'ascii');
  const vectors: readonly [number, string][] = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [seconds, expected] of vectors) assert.equal(totpCode(secret, seconds * 1000, 8), expected);
});

test('TOTP accepts adjacent steps once and rejects replay or stale steps', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  let used: number | null = null;
  const current = 1_800_000_000_000;
  const previousCode = totpCode(secret, current - 30_000);
  const previousStep = matchingTotpStep(secret, previousCode, current, used);
  assert.notEqual(previousStep, null);
  used = previousStep;
  assert.equal(matchingTotpStep(secret, previousCode, current, used), null, 'same step cannot be replayed');
  assert.equal(matchingTotpStep(secret, totpCode(secret, current - 60_000), current, used), null, 'two steps old is stale');
  assert.notEqual(matchingTotpStep(secret, totpCode(secret, current), current, used), null);
});
