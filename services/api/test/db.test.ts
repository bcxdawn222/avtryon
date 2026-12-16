import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDb } from '../src/db.ts';

test('a database from before xmax_model_id gets the column and keeps its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avtryon-db-'));
  const file = join(dir, 'old.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE session (ticket_id TEXT PRIMARY KEY, account_id INTEGER NOT NULL, state TEXT NOT NULL,
      xmax_session_id TEXT UNIQUE, claimed_at INTEGER NOT NULL, started_at INTEGER, last_beat_at INTEGER, closed_at INTEGER,
      charged_ms INTEGER NOT NULL DEFAULT 0);
      INSERT INTO session (ticket_id, account_id, state, claimed_at) VALUES ('t1', 1, 'closed', 1);`);
    old.close();
    const db = openDb(file);
    const columns = (db.prepare('PRAGMA table_info(session)').all() as { name: string }[]).map((c) => c.name);
    assert.ok(columns.includes('xmax_model_id'));
    assert.equal((db.prepare('SELECT count(*) AS n FROM session').get() as { n: number }).n, 1);
    db.close();
    openDb(file).close(); // a second open does not add it again
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
