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
CREATE TABLE IF NOT EXISTS login (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id),
  expires_at INTEGER NOT NULL
);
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
  removed_at INTEGER
);
CREATE TABLE IF NOT EXISTS points_snapshot (
  at INTEGER PRIMARY KEY,
  balance REAL NOT NULL
);
`;

/** Columns added after a table first shipped: ALTER only when missing, so old files open unchanged otherwise. */
const ADDED_COLUMNS: readonly { table: string; column: string; sql: string }[] = [
  { table: 'session', column: 'xmax_model_id', sql: 'ALTER TABLE session ADD COLUMN xmax_model_id TEXT' },
  { table: 'session', column: 'revoked_at', sql: 'ALTER TABLE session ADD COLUMN revoked_at INTEGER' },
  { table: 'account', column: 'note', sql: "ALTER TABLE account ADD COLUMN note TEXT NOT NULL DEFAULT ''" },
  { table: 'account', column: 'disabled_at', sql: 'ALTER TABLE account ADD COLUMN disabled_at INTEGER' },
  { table: 'admin_user', column: 'last_totp_step', sql: 'ALTER TABLE admin_user ADD COLUMN last_totp_step INTEGER' },
  { table: 'admin_login_fail', column: 'name', sql: "ALTER TABLE admin_login_fail ADD COLUMN name TEXT NOT NULL DEFAULT '(invalid)'" },
];

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Files from before a column get it; sessions open before xmax_model_id have none, so their relays are refused.
  for (const { table, column, sql } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column)) db.exec(sql);
  }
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
