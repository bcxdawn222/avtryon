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
`;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Files from before xmax_model_id get the column; sessions open at that point have none, so their relays are refused.
  const columns = db.prepare('PRAGMA table_info(session)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'xmax_model_id')) db.exec('ALTER TABLE session ADD COLUMN xmax_model_id TEXT');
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
