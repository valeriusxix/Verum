import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDbUnavailable } from '../src/db';
import { syncContract, type SyncDeps } from '../src/ingest/sync';
import { attesterLimits, daysToSeal, type AttesterTx } from '../src/attester';
import { rollupProject } from '../src/rollup';
import { Scheduler, syncIntervalMs } from '../src/scheduler';
import { dbTest } from './db';
import { silentLog } from './fakes';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-22T12:00:00Z');

test('sync interval: active contracts every tick, quiet ones less often (22 Dec review)', () => {
  assert.equal(syncIntervalMs(NOW - HOUR, NOW), 0);
  assert.equal(syncIntervalMs(NOW - 25 * HOUR, NOW), 10 * 60_000);
  assert.equal(syncIntervalMs(NOW - 8 * 24 * HOUR, NOW), 30 * 60_000);
  assert.equal(syncIntervalMs(null, NOW), 30 * 60_000);
});

test('database errors: an outage is told apart from data the database refuses', () => {
  const err = (code: string) => Object.assign(new Error('x'), { code });
  for (const c of ['CONNECTION_CLOSED', 'CONNECT_TIMEOUT', 'ECONNREFUSED', '08006', '57P01', '53300']) assert.equal(isDbUnavailable(err(c)), true, c);
  for (const c of ['23514', '22021', '22003', '23505']) assert.equal(isDbUnavailable(err(c)), false, c);
  assert.equal(isDbUnavailable(new Error('explorer 502')), false);
});

test('seal days: only the latest at first, then what was missed, at most a week', () => {
  assert.deepEqual(daysToSeal(null, 100), [100]);
  assert.deepEqual(daysToSeal(99, 100), [100]);
  assert.deepEqual(daysToSeal(97, 100), [98, 99, 100]);
  assert.deepEqual(daysToSeal(50, 100), [94, 95, 96, 97, 98, 99, 100]);
  assert.deepEqual(daysToSeal(100, 100), []);
});

test('attester limits: a mark in flight is not sent twice; a restart clears the breaker but not the budget', () => {
  const tx = (over: Partial<AttesterTx>): AttesterTx => ({ project_id: 1, kind: 'markMilestone', idx: 0, status: 'sent', sent_at: new Date(NOW - 5 * HOUR), ...over });
  const l = attesterLimits([tx({})], 100, NOW, 0);
  assert.equal(l.markPaused(1, 0), true);
  assert.equal(l.markPaused(1, 1), false);
  assert.equal(attesterLimits([tx({ status: 'dropped' })], 100, NOW, 0).markPaused(1, 0), false);

  const seals = [1, 2, 3].map((project_id) => tx({ project_id, kind: 'snapshot', idx: null, status: 'reverted' }));
  assert.equal(attesterLimits(seals, 100, NOW, 0).broken, true);
  const restarted = attesterLimits(seals, 100, NOW, NOW - HOUR);
  assert.equal(restarted.broken, false);
  assert.equal(restarted.left, 97);
});

dbTest('size limit: a contract or project over the row limit is refused, without a request', async (sql) => {
  const address = `0x${'c1'.repeat(20)}`;
  await sql`insert into projects (id, slug, name) values (1, 'big', 'big')`;
  await sql`insert into contracts (address, project_id, creator_address) values (${address}, 1, ${address})`;
  await sql`
    insert into txs (hash, kind, log_index, contract, block, ts, from_addr, to_addr, value_wei, success)
    select 'h' || n, 'ext', -1, ${address}, n, now(), ${address}, ${address}, 0, true from generate_series(1, 6) n`;
  const never = new Proxy({}, { get: (_t, k) => () => assert.fail(`unexpected request: ${String(k)}`) }) as never;
  const deps = { sql, api: never, rpc: never, log: silentLog, maxRows: 5 } as SyncDeps;
  await assert.rejects(syncContract(deps, address, 100, 'high'), /too large to index/);
  await sql`update contracts set last_synced_block = 100`;
  await assert.rejects(rollupProject({ sql, rpc: never, log: silentLog, maxRows: 5 }, 1, NOW), /over the limit of 5/);
});

dbTest('scheduler: hidden pages are not indexed; quiet contracts wait their turn', async (sql) => {
  const at = (n: number) => `0x${String(n).repeat(40)}`;
  const [active, quiet, hidden] = [at(1), at(2), at(3)];
  await sql`insert into projects (id, slug, name, hidden_at) values (1, 'shown', 'shown', null), (2, 'hidden', 'hidden', now())`;
  for (const [address, project, lastTx] of [[active, 1, '1 hour'], [quiet, 1, '3 days'], [hidden, 2, '1 hour']] as const) {
    await sql`insert into contracts (address, project_id, creator_address, last_synced_block) values (${address}, ${project}, ${address}, 50)`;
    await sql`insert into sync_progress (contract, status, updated_at) values (${address}, 'synced', now() - interval '3 minutes')`;
    await sql`insert into txs (hash, kind, contract, block, ts, from_addr, success)
              values (${address}, 'ext', ${address}, 1, now() - ${lastTx}::interval, ${address}, true)`;
  }
  const tried: string[] = [];
  const log = { ...silentLog, error: (_m: string, f?: Record<string, unknown>) => void tried.push(String(f?.address)) };
  const api = new Proxy({}, { get: (_t, k) => (k === 'indexedHead' ? async () => 100 : async () => Promise.reject(new Error('offline'))) });
  const scheduler = new Scheduler({ sql, api, rpc: {}, log, maxRows: 1000 } as unknown as SyncDeps);
  await scheduler.tick();
  await scheduler.drain();
  assert.deepEqual(tried, [active]);
});
