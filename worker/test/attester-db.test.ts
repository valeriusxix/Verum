/** The attester's limits against a real Postgres, with a fake chain (22 Dec 2026 review). */
import assert from 'node:assert/strict';
import { verumRegistryAbi } from '@verum/shared';
import { decodeFunctionData, type Hex } from 'viem';
import { attest, markMilestones, sealProjects, sealableDay, type AttesterDeps } from '../src/attester';
import type { Sql } from '../src/db';
import { DAY_MS } from '../src/metrics/model';
import { dbTest } from './db';
import { silentLog } from './fakes';

const REGISTRY = '0xf5b151fccf3c4b79345643f634f29a584d461390';
const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const NOW = Date.now();
const LATEST = sealableDay(NOW);

interface Sent {
  fn: string;
  project: number;
  arg: bigint | number;
}

/** A registry that mines every tx; `reverts` says which ones fail. */
const fakeChain = (sql: Sql, reverts: (s: Sent) => boolean = () => false, maxTxsPerDay = 300) => {
  const sent: Sent[] = [];
  const errors: string[] = [];
  const lastPeriodEnd = new Map<number, number>();
  const statuses = new Map<string, 'success' | 'reverted'>();
  const receipt = ({ hash }: { hash: string }) => ({ status: statuses.get(hash), gasUsed: 50_000n });
  const log = { ...silentLog, error: (msg: string, f?: { error?: string }) => void errors.push(`${msg} ${f?.error ?? ''}`) };
  const deps = {
    sql,
    log,
    rollup: { sql, rpc: {}, log, maxRows: 1000 },
    api: { client: { v1: async () => ({ status: '1', result: { blockNumber: '500' } }) } },
    registry: { network: 'mainnet', address: REGISTRY },
    minBalanceQie: null,
    maxTxsPerDay,
    wallet: {
      account: { address: wallet(0xffff) },
      sendTransaction: async ({ data }: { data: Hex }) => {
        const call = decodeFunctionData({ abi: verumRegistryAbi, data });
        const [id, arg] = call.args as unknown as [bigint, bigint | number];
        const s: Sent = { fn: call.functionName, project: Number(id), arg };
        sent.push(s);
        const hash = `0x${sent.length.toString(16).padStart(64, '0')}`;
        const failed = reverts(s);
        statuses.set(hash, failed ? 'reverted' : 'success');
        if (!failed && s.fn === 'snapshot') lastPeriodEnd.set(s.project, Number(arg));
        return hash;
      },
    },
    publicClient: {
      getBalance: async () => 10n ** 18n,
      readContract: async ({ args }: { args: [bigint] }) => lastPeriodEnd.get(Number(args[0])) ?? 0,
      simulateContract: async () => ({}),
      request: async () => '0xc350',
      waitForTransactionReceipt: async (r: { hash: string }) => receipt(r),
      getTransactionReceipt: async (r: { hash: string }) => receipt(r),
    },
  } as unknown as AttesterDeps;
  return { deps, sent, errors, lastPeriodEnd };
};

/** A claimed project with one synced contract its owner deployed (or, unverified, someone else did). */
const project = async (sql: Sql, id: number, o: { verified?: boolean; hidden?: boolean } = {}) => {
  await sql`
    insert into projects (id, slug, name, owner_address, onchain_project_id, registry_network, claimed, registered_at, hidden_at)
    values (${id}, ${`project-${id}`}, 'P', ${wallet(id)}, ${id}, 'mainnet', true, ${new Date(NOW - 10 * DAY_MS)}, ${o.hidden ? new Date() : null})`;
  await sql`
    insert into contracts (address, project_id, creator_address, last_synced_block)
    values (${wallet(1000 + id)}, ${id}, ${o.verified === false ? wallet(0xdead) : wallet(id)}, 1000)`;
  await sql`insert into sync_progress (contract, status) values (${wallet(1000 + id)}, 'synced')`;
};
/** Stats that reach every milestone below. */
const reach = (sql: Sql) => sql`
  insert into project_stats (project_id, as_of, raw_dau, organic_dau, raw_wau, organic_wau, raw_mau, organic_mau, organic_wau_prev,
    cumulative_wallets, cumulative_organic, tx_count_30d, qie_volume_30d, qusdc_volume_30d)
  select id, now(), 0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 0, 0 from projects`;
const milestone = (sql: Sql, projectId: number, idx: number) => sql`
  insert into milestones (project_id, idx, metric, op, target, window_days) values (${projectId}, ${idx}, 'tx_count_30d', '>=', 1, 365)`;
const periodEnd = (day: number) => (day * DAY_MS) / 1000;

dbTest('seals: only owner-verified, visible projects are sealed, once a day', async (sql) => {
  await project(sql, 1);
  await project(sql, 2, { verified: false });
  await project(sql, 3, { hidden: true });
  const c = fakeChain(sql);
  await sealProjects(c.deps, NOW);
  await sealProjects(c.deps, NOW);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.sent, [{ fn: 'snapshot', project: 1, arg: BigInt(periodEnd(LATEST)) }]);
  assert.deepEqual([...(await sql`select kind, status from attester_txs`)], [{ kind: 'snapshot', status: 'success' }]);
});

dbTest('seals: days missed during an outage are sealed oldest first', async (sql) => {
  await project(sql, 1);
  const c = fakeChain(sql);
  c.lastPeriodEnd.set(1, periodEnd(LATEST - 3));
  await sealProjects(c.deps, NOW);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.sent.map((s) => Number(s.arg)), [LATEST - 2, LATEST - 1, LATEST].map(periodEnd));
});

dbTest('limits: one project whose marks revert is paused; Seals and other projects go on', async (sql) => {
  await project(sql, 1);
  await project(sql, 2);
  for (const idx of [0, 1, 2]) await milestone(sql, 1, idx);
  await milestone(sql, 2, 0);
  await reach(sql);
  const c = fakeChain(sql, (s) => s.fn === 'markMilestone' && s.project === 1);
  for (let i = 0; i < 5; i++) await markMilestones(c.deps, NOW);
  assert.deepEqual(c.sent, [
    { fn: 'markMilestone', project: 1, arg: 0 },
    { fn: 'markMilestone', project: 2, arg: 0 },
  ]);
  c.sent.length = 0;
  await sealProjects(c.deps, NOW);
  assert.deepEqual(c.sent.map((s) => s.project), [1, 2]);
});

dbTest('limits: Seals reverting on three projects stop the attester; on one project they pause only that one', async (sql) => {
  for (const id of [1, 2, 3, 4]) await project(sql, id);
  const one = fakeChain(sql, (s) => s.project === 1);
  await sealProjects(one.deps, NOW);
  await sealProjects(one.deps, NOW);
  assert.deepEqual(one.sent.map((s) => s.project), [1, 2, 3, 4]);

  await sql`delete from attester_txs`;
  await sql`delete from snapshots`;
  const all = fakeChain(sql, () => true);
  await attest(all.deps, NOW);
  await attest(all.deps, NOW);
  assert.deepEqual(all.sent.map((s) => s.project), [1, 2, 3]);
  assert.ok(all.errors.some((e) => e.startsWith('attester stopped')));
});

dbTest('limits: the daily budget holds, and marks cannot use up the part kept for Seals', async (sql) => {
  for (const id of [1, 2, 3, 4, 5, 6]) {
    await project(sql, id);
    await milestone(sql, id, 0);
  }
  await reach(sql);
  const c = fakeChain(sql, () => false, 8);
  await markMilestones(c.deps, NOW);
  assert.equal(c.sent.length, 2, 'a quarter of 8');
  await sealProjects(c.deps, NOW);
  assert.equal(c.sent.length, 8);
  await sealProjects(c.deps, NOW);
  assert.equal(c.sent.length, 8, 'counted from the database, so a later pass (or a restart) gets no new budget');
});
