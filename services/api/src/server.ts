import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';

const config = loadConfig(process.env);
mkdirSync(dirname(config.dbPath), { recursive: true });
const app = buildApp({ config, db: openDb(config.dbPath), fetchImpl: fetch, now: Date.now, logger: true });
await app.listen({ host: config.host, port: config.port });
