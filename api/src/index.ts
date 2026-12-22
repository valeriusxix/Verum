import { serve } from '@hono/node-server';
import { resolveRegistry } from '@verum/shared';
import { createApp } from './app';
import { createDb, unverifiedDb } from './db';
import { loadEnv } from './env';
import { createPgRepo } from './repo';

const env = loadEnv();
if (unverifiedDb(env.DATABASE_URL, env.DATABASE_CA_CERT)) console.warn('[api] database certificate is not verified: set DATABASE_CA_CERT (see .env.example)');
const sql = createDb(env.DATABASE_URL, env.DATABASE_CA_CERT);
const registryNetwork = env.REGISTRY_NETWORK ?? env.VERUM_NETWORK;
const app = createApp(createPgRepo(sql, registryNetwork), {
  registry: resolveRegistry(registryNetwork, env.REGISTRY_ADDRESS),
  trustedProxyHops: env.TRUSTED_PROXY_HOPS,
});

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port}`);
});

const shutdown = async () => {
  server.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
