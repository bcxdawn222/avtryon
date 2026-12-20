import { DatabaseSync } from 'node:sqlite';

// One SQLite file (node:sqlite, no native dependency). Times are ms since the Unix epoch; balances are ms of try-on.

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  invite_hash TEXT NOT NULL UNIQUE,
  balance_ms INTEGER NOT NULL CHECK (balance_ms >= 0 OR balance_ms < 0),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS account_credentials (
  account_id INTEGER PRIMARY KEY REFERENCES account(id),
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rt_grant (
  ticket_id TEXT PRIMARY KEY,
  login_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  web INTEGER NOT NULL,
  character_id ANY
) STRICT;
CREATE INDEX IF NOT EXISTS rt_grant_expiry ON rt_grant(expires_at);
CREATE TABLE IF NOT EXISTS session (
  ticket_id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  state TEXT NOT NULL CHECK (state IN ('claimed', 'open', 'closed')),
  xmax_session_id TEXT UNIQUE,
  xmax_model_id TEXT,
  claimed_at INTEGER NOT NULL,
  started_at INTEGER,
  last_beat_at INTEGER,
  closed_at INTEGER,
  charged_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS session_live ON session (account_id) WHERE state IN ('claimed', 'open');
-- One row per picture uploaded for "become the person in a picture" (plan PR5d). The row is written before the upload:
-- who uploaded, the picture's sha256, when. url stays null until uploaded.
CREATE TABLE IF NOT EXISTS character_image (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  image_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  url TEXT,
  uploaded_at INTEGER,
  removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS character_image_account ON character_image (account_id);
CREATE TABLE IF NOT EXISTS garment_image (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('top', 'bottom', 'dress')),
  url TEXT NOT NULL,
  image_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS garment_image_account ON garment_image (account_id);
-- Admin backend (docs/plans/admin.md). Secrets are stored hashed (tokens) or as the admin's own TOTP seed.
CREATE TABLE IF NOT EXISTS admin_user (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE TABLE IF NOT EXISTS admin_setup (
  token_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  totp_secret TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS admin_session (
  token_hash TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admin_user(id),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  ip TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_login_fail (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_login_fail_ip ON admin_login_fail (ip, at);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  admin_id INTEGER REFERENCES admin_user(id),
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  ip TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at);
CREATE TABLE IF NOT EXISTS catalog_garment (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('top', 'bottom', 'dress')),
  url TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  category TEXT NOT NULL DEFAULT 'role',
  thumb TEXT NOT NULL DEFAULT '',
  preset_id INTEGER
);
CREATE TABLE IF NOT EXISTS points_snapshot (
  at INTEGER PRIMARY KEY,
  balance REAL NOT NULL
);
-- Official character catalog (reusable reference pictures with a prompt).
CREATE TABLE IF NOT EXISTS catalog_character (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);
-- Redeem codes: only the SHA-256 of a code is stored; the plaintext is shown once when generated.
CREATE TABLE IF NOT EXISTS redeem_code (
  id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  amount_ms INTEGER NOT NULL CHECK (amount_ms > 0),
  status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'redeemed', 'void')),
  batch TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  redeemed_by INTEGER REFERENCES account(id),
  redeemed_at INTEGER,
  voided_at INTEGER,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS redeem_code_batch ON redeem_code (batch, status);
-- Every balance change is mirrored here; account.balance_ms stays the authoritative balance.
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  delta_ms INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('recharge', 'redeem', 'adjust', 'consume', 'refund')),
  ref TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  balance_after_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wallet_ledger_account ON wallet_ledger (account_id, created_at DESC, id DESC);
-- Paid time plans and internal orders (no payment gateway yet: an admin confirms a pending order).
CREATE TABLE IF NOT EXISTS plan (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  base_ms INTEGER NOT NULL CHECK (base_ms >= 0),
  bonus_ms INTEGER NOT NULL DEFAULT 0 CHECK (bonus_ms >= 0),
  level INTEGER NOT NULL DEFAULT 0,
  duration_days INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  account_id INTEGER NOT NULL REFERENCES account(id),
  plan_id INTEGER NOT NULL REFERENCES plan(id),
  plan_name TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  credits_ms INTEGER NOT NULL CHECK (credits_ms >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  paid_by TEXT,
  note TEXT NOT NULL DEFAULT '',
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS orders_account ON orders (account_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status, created_at DESC);
`;

/** Columns added after a table first shipped: ALTER only when missing, so old files open unchanged otherwise. */
const ADDED_COLUMNS: readonly { table: string; column: string; sql: string }[] = [
  { table: 'login', column: 'legacy_desktop', sql: 'ALTER TABLE login ADD COLUMN legacy_desktop INTEGER NOT NULL DEFAULT 0' },
  { table: 'login', column: 'verified', sql: 'ALTER TABLE login ADD COLUMN verified INTEGER NOT NULL DEFAULT 0' },
  { table: 'session', column: 'xmax_model_id', sql: 'ALTER TABLE session ADD COLUMN xmax_model_id TEXT' },
  { table: 'session', column: 'upstream_credit', sql: 'ALTER TABLE session ADD COLUMN upstream_credit INTEGER' },
  { table: 'session', column: 'stop_pending', sql: 'ALTER TABLE session ADD COLUMN stop_pending INTEGER NOT NULL DEFAULT 0' },
  { table: 'session', column: 'revoked_at', sql: 'ALTER TABLE session ADD COLUMN revoked_at INTEGER' },
  { table: 'account', column: 'note', sql: "ALTER TABLE account ADD COLUMN note TEXT NOT NULL DEFAULT ''" },
  { table: 'account', column: 'disabled_at', sql: 'ALTER TABLE account ADD COLUMN disabled_at INTEGER' },
  { table: 'admin_user', column: 'last_totp_step', sql: 'ALTER TABLE admin_user ADD COLUMN last_totp_step INTEGER' },
  { table: 'admin_login_fail', column: 'name', sql: "ALTER TABLE admin_login_fail ADD COLUMN name TEXT NOT NULL DEFAULT '(invalid)'" },
  { table: 'catalog_character', column: 'category', sql: "ALTER TABLE catalog_character ADD COLUMN category TEXT NOT NULL DEFAULT 'role'" },
  { table: 'catalog_character', column: 'thumb', sql: "ALTER TABLE catalog_character ADD COLUMN thumb TEXT NOT NULL DEFAULT ''" },
  { table: 'catalog_character', column: 'preset_id', sql: 'ALTER TABLE catalog_character ADD COLUMN preset_id INTEGER' },
];

export function openDb(path: string): Db {
  return initializeDb(new DatabaseSync(path));
}

export function initializeDb(db: Db): Db {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Files from before a column get it; sessions open before xmax_model_id have none, so their relays are refused.
  for (const { table, column, sql } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column)) db.exec(sql);
  }
  db.exec('CREATE INDEX IF NOT EXISTS session_pending ON session (account_id) WHERE stop_pending = 1');
  const images = db.prepare('PRAGMA table_info(character_image)').all() as { name: string }[];
  if (images.some((c) => c.name === 'confirmed_at')) {
    db.exec(`BEGIN;
      CREATE TABLE character_image_new (
        id INTEGER PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES account(id),
        image_sha256 TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        url TEXT,
        uploaded_at INTEGER,
        removed_at INTEGER
      );
      INSERT INTO character_image_new (id, account_id, image_sha256, created_at, url, uploaded_at, removed_at)
        SELECT id, account_id, image_sha256, confirmed_at, url, uploaded_at, removed_at FROM character_image;
      DROP TABLE character_image;
      ALTER TABLE character_image_new RENAME TO character_image;
      CREATE INDEX IF NOT EXISTS character_image_account ON character_image (account_id);
      COMMIT;`);
  }
  return db;
}

export function transaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
