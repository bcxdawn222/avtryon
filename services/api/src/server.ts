import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { startPointsSampler } from './admin/points.ts';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';

const config = loadConfig(process.env);
mkdirSync(dirname(config.dbPath), { recursive: true });
const db = openDb(config.dbPath);
const app = buildApp({ config, db, fetchImpl: fetch, now: Date.now, logger: true });
const stopSampler = startPointsSampler({ config, db, fetchImpl: fetch, now: Date.now });
app.addHook('onClose', async () => stopSampler());
await app.listen({ host: config.host, port: config.port });

// Let pending requests finish, then settle live sessions and send the upstream stop before a service restart.
process.once('SIGTERM', async () => {
  await app.close();
  db.close();
});
