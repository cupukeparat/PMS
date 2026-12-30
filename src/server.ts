import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Db } from './db.ts';

const config = loadConfig();
const db = new Db(config.databaseUrl);
await db.assertIsolated();
const app = await buildApp({ db, config, now: () => new Date() }, { logger: true });
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 3000) });

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => { await app.close(); await db.close(); });
