import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAccount, topUp } from './accounts.ts';
import { openDb } from './db.ts';

// Accounts by hand until there is a back office:
//   node --env-file=.env src/admin.ts add <name> <hours>    prints the invite code once
//   node --env-file=.env src/admin.ts topup <id> <hours>

const [command, target, hoursText] = process.argv.slice(2);
const hours = Number(hoursText);
if (!['add', 'topup'].includes(command ?? '') || !target || !(hours > 0)) {
  process.stderr.write('usage: admin.ts add <name> <hours> | topup <account id> <hours>\n');
  process.exit(2);
}
const dbPath = process.env.DB_PATH || 'data/avtryon.db';
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
const ms = Math.round(hours * 3_600_000);
if (command === 'add') {
  const { id, inviteCode } = createAccount(db, target, ms, Date.now());
  process.stdout.write(`account ${id} "${target}", ${hours} h. Invite code (shown once): ${inviteCode}\n`);
} else {
  topUp(db, Number(target), ms);
  process.stdout.write(`account ${target} +${hours} h\n`);
}
