/**
 * Worker daemon (§3): sync every 2 min; prices + metrics rollup every 10 min; registry listener
 * every 30 s (so a new registration starts backfilling within seconds). Day 9: attester cron.
 * 16 Dec: pre-index pass every 6 h, so contracts verified after launch get unclaimed pages.
 *
 *   pnpm --filter @verum/worker start          # run forever
 *   pnpm --filter @verum/worker start --once   # sync (incl. backfills), prices, rollup; then exit
 */
import { NETWORKS, PREINDEX_INTERVAL_MS, REGISTRY_POLL_MS, ROLLUP_INTERVAL_MS, SYNC_INTERVAL_MS } from '@verum/shared';
import { createContext } from './context';
import { unverifiedDb } from './db';
import { migrate } from './db/migrate';
import { logger } from './log';
import { syncPrices } from './prices';
import { syncChainActivity } from './activity';
import { attest, attesterMatches } from './attester';
import { preindexVerified } from './preindex-job';
import { syncPulse } from './pulse';
import { releaseForeignClaims, syncRegistry } from './registry/listener';
import { rollupAll } from './rollup';
import { Scheduler } from './scheduler';

const log = logger('worker');
const once = process.argv.includes('--once');

const main = async () => {
  const { env, sql, api, rpc, deps, registryDeps, attesterDeps } = createContext();
  const { chain, explorer } = NETWORKS[env.VERUM_NETWORK];
  log.info('starting', {
    chain: chain.id,
    explorer: explorer.url,
    registry: registryDeps ? `${registryDeps.registry.network}:${registryDeps.registry.address}` : 'none',
    once,
  });

  if (unverifiedDb(env.DATABASE_URL, env.DATABASE_CA_CERT)) log.warn('database certificate is not verified: set DATABASE_CA_CERT (see .env.example)');
  await migrate(sql);
  const scheduler = new Scheduler(deps);

  let listening = false;
  /** When the listener last finished a pass. Behind for this long = something needs a look. */
  let lastPassAt = Date.now();
  const LISTENER_STALL_MS = 10 * 60_000;
  const listen = async () => {
    if (!registryDeps || listening) return;
    listening = true;
    try {
      const r = await syncRegistry(registryDeps);
      lastPassAt = Date.now();
      if (r.events) log.info('registry pass', { events: r.events, failed: r.failed, new_contracts: r.newContracts, head: r.head });
      // New registrations jump the queue (§5.1.4): start their backfill now, not at the next tick.
      if (r.newContracts > 0) void scheduler.tick();
    } catch (err) {
      const stalledMs = Date.now() - lastPassAt;
      log.error(stalledMs > LISTENER_STALL_MS ? 'REGISTRY LISTENER STALLED: new registrations are not being read' : 'registry pass failed', {
        error: err instanceof Error ? err.message : String(err),
        minutes_behind: Math.round(stalledMs / 60_000),
      });
    } finally {
      listening = false;
    }
  };
  if (registryDeps) await releaseForeignClaims(registryDeps);
  else log.warn('no registry for this network: registrations are not read');
  await listen();

  // Attester (§6): only if a key is set and it IS the registry's attester (else every call reverts).
  let attester = attesterDeps;
  if (attester) {
    const ok = await attesterMatches(attester).catch((err) => {
      log.error('attester check failed', { error: err instanceof Error ? err.message : String(err) });
      return false;
    });
    if (!ok) {
      log.warn('ATTESTER_PK is not the registry attester: Seals and milestone marks are off', {
        key: attester.wallet.account!.address,
        registry: `${attester.registry.network}:${attester.registry.address}`,
      });
      attester = null;
    } else {
      log.info('attester on', { address: attester.wallet.account!.address, registry: attester.registry.network });
    }
  } else {
    log.warn('no ATTESTER_PK: Seals and milestone marks are off');
  }

  let rolling = false;
  const rollup = async () => {
    if (rolling) return;
    rolling = true;
    try {
      await syncPrices({ sql, rpc, api, log: logger('prices') }).catch((err) =>
        log.error('price sync failed', { error: err instanceof Error ? err.message : String(err) }),
      );
      await rollupAll({ sql, rpc, log: logger('rollup'), maxRows: env.MAX_ROWS_PER_PROJECT });
      await syncPulse({ sql, rpc, api, log: logger('pulse') }).catch((err) =>
        log.error('pulse failed', { error: err instanceof Error ? err.message : String(err) }),
      );
      await syncChainActivity({ sql, api, log: logger('activity') }).catch((err) =>
        log.error('chain activity failed', { error: err instanceof Error ? err.message : String(err) }),
      );
      // After the rollup, so a day's numbers are final before they're sealed (daily, from 00:05 UTC).
      if (attester) {
        await attest(attester).catch((err) =>
          log.error('attester pass failed', { error: err instanceof Error ? err.message : String(err) }),
        );
      }
    } finally {
      rolling = false;
    }
  };

  let preindexing = false;
  const preindex = async () => {
    if (preindexing) return;
    preindexing = true;
    try {
      const r = await preindexVerified({ sql, api, log: logger('preindex') });
      if (r.added > 0) {
        log.info('pre-index pass', { new_pages: r.pages, new_contracts: r.added });
        void scheduler.tick(); // start their backfill now, not at the next tick
      }
    } catch (err) {
      log.error('pre-index pass failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      preindexing = false;
    }
  };

  await scheduler.tick();
  if (once) {
    await scheduler.drain();
    await rollup();
    await sql.end({ timeout: 5 });
    return;
  }
  void rollup();
  // First pass a few minutes after start, so a restart doesn't compete with the first sync.
  const preindexKickoff = setTimeout(() => void preindex(), 5 * 60_000);
  const preindexTimer = setInterval(() => void preindex(), PREINDEX_INTERVAL_MS);
  const syncTimer = setInterval(() => void scheduler.tick(), SYNC_INTERVAL_MS);
  const rollupTimer = setInterval(() => void rollup(), ROLLUP_INTERVAL_MS);
  const registryTimer = setInterval(() => void listen(), REGISTRY_POLL_MS);

  const shutdown = async (signal: string) => {
    log.info('shutting down', { signal });
    clearInterval(syncTimer);
    clearInterval(rollupTimer);
    clearInterval(registryTimer);
    clearTimeout(preindexKickoff);
    clearInterval(preindexTimer);
    await scheduler.drain();
    while (rolling || preindexing) await new Promise((r) => setTimeout(r, 250));
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
};

main().catch((err) => {
  log.error('fatal', { error: err instanceof Error ? err.stack : String(err) });
  process.exit(1);
});
