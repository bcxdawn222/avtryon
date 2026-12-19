import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAccount, topUp } from './accounts.ts';
import { generateTotpSecret, randomToken, tokenHash } from './admin/crypto.ts';
import { openDb } from './db.ts';

// Accounts and initial admin setup by hand:
//   node --env-file=.env src/admin.ts add <name> <hours>
//   node --env-file=.env src/admin.ts topup <id> <hours>
//   node --env-file=.env src/admin.ts admin-setup <name> [hours valid, default 0.5, at most 24]

const [command, target, hoursText] = process.argv.slice(2);
const isAccountCommand = command === 'add' || command === 'topup';
const hours = Number(hoursText);
// A setup link is one-time and replaces older ones; it may stay valid up to 24 h, since the owner may not open it at once.
const SETUP_MAX_HOURS = 24;
const setupHoursOk = hoursText === undefined || (hours > 0 && hours <= SETUP_MAX_HOURS);
if (!target || (command === 'admin-setup' ? !setupHoursOk : !isAccountCommand || !(hours > 0))) {
  process.stderr.write('usage: admin.ts add <name> <hours> | topup <account id> <hours> | admin-setup <name> [hours, at most 24]\n');
  process.exit(2);
}
const dbPath = process.env.DB_PATH || 'data/avtryon.db';
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);

if (command === 'admin-setup') {
  const name = target;
  if (name !== name.trim() || name.length < 1 || name.length > 30 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('admin name must be 1-30 characters, trimmed, and contain no control characters');
  const adminOrigin = (process.env.ADMIN_ORIGIN ?? '').replace(/\/+$/, '');
  if (!adminOrigin) throw new Error('ADMIN_ORIGIN is required for admin-setup');
  if (db.prepare('SELECT 1 FROM admin_user WHERE name = ?').get(name)) throw new Error(`admin "${name}" already exists`);
  const token = randomToken();
  const secret = generateTotpSecret();
  const expiresAt = Date.now() + Math.round((hoursText === undefined ? 0.5 : hours) * 3_600_000);
  const at = Date.now();
  db.prepare('UPDATE admin_setup SET used_at = ? WHERE name = ? AND used_at IS NULL').run(at, name);
  db.prepare('INSERT INTO admin_setup (token_hash, name, totp_secret, expires_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash(token), name, secret, expiresAt);
  process.stdout.write(`setup link (shown once, valid until ${new Date(expiresAt).toISOString()}): ${adminOrigin}/avtryon/admin/#/setup/${token}\n`);
} else {
  const ms = Math.round(hours * 3_600_000);
  if (command === 'add') {
    const { id, inviteCode } = createAccount(db, target, ms, Date.now());
    process.stdout.write(`account ${id} "${target}", ${hours} h. Invite code (shown once): ${inviteCode}\n`);
  } else {
    topUp(db, Number(target), ms, Date.now(), '命令行充值');
    process.stdout.write(`account ${target} +${hours} h\n`);
  }
}
