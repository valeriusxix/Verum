/** The registry listener against a real Postgres, with a fake chain and explorer (22 Dec 2026 review). */
import assert from 'node:assert/strict';
import { encodeMetadataURI, toMilestoneArgs, verumRegistryAbi } from '@verum/shared';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Hex } from 'viem';
import type { Sql } from '../src/db';
import { contractOwner, refreshOwners, syncRegistry, type RegistryDeps } from '../src/registry/listener';
import { dbTest } from './db';
import { silentLog } from './fakes';

const REGISTRY = '0xf5b151fccf3c4b79345643f634f29a584d461390';
const wallet = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(20)}`;
const [ALICE, BOB, DEPLOYER] = [wallet(0xa1), wallet(0xb2), wallet(0xd4)] as [string, string, string];
const [C1, C2, C3] = [wallet(0x11), wallet(0x22), wallet(0x33)] as [string, string, string];

const rawLog = (eventName: string, args: Record<string, unknown>, block: number, logIndex: number) => {
  const item = getAbiItem({ abi: verumRegistryAbi, name: eventName as never }) as unknown as { inputs: { name: string; indexed?: boolean }[] };
  const data = item.inputs.filter((i) => !i.indexed);
  return {
    address: REGISTRY,
    topics: encodeEventTopics({ abi: verumRegistryAbi, eventName: eventName as never, args: args as never }) as Hex[],
    data: encodeAbiParameters(data as never, data.map((i) => args[i.name]) as never),
    blockNumber: `0x${block.toString(16)}`,
    logIndex: `0x${logIndex.toString(16)}`,
    transactionHash: `0x${String(block * 100 + logIndex).padStart(64, '0')}`,
    transactionIndex: '0x0',
    blockHash: `0x${'00'.repeat(32)}`,
    removed: false,
  };
};
const metadata = (name: string) => encodeMetadataURI({ name, track: 5, team_wallets: [] });
const registered = (id: number, owner: string, slug: string, block: number, uri = metadata(slug)) =>
  rawLog('ProjectRegistered', { id: BigInt(id), owner, slug, metadataURI: uri }, block, 0);
const listed = (id: number, contracts: string[], block: number) => rawLog('ContractsAdded', { id: BigInt(id), contracts }, block, 1);
const milestones = (id: number, windowDays: number, block: number) => {
  const slots = toMilestoneArgs([{ metric: 'tx_count_30d', target: 1, window_days: 90 }]);
  slots[0].windowDays = windowDays;
  return rawLog('MilestonesSet', { id: BigInt(id), milestones: slots }, block, 2);
};

interface Chain {
  logs: ReturnType<typeof rawLog>[];
  /** contract -> deployer, from the explorer. Addresses not listed aren't contracts. */
  creators: Record<string, string>;
  /** contract -> its on-chain owner() */
  owners: Record<string, string>;
  head: number;
  lookups: string[];
}
const chain = (over: Partial<Chain>): Chain => ({ logs: [], creators: {}, owners: {}, head: 1000, lookups: [], ...over });

const deps = (sql: Sql, c: Chain): RegistryDeps =>
  ({
    sql,
    log: silentLog,
    registry: { network: 'mainnet', address: REGISTRY, deployBlock: 1 },
    client: {
      getBlockNumber: async () => BigInt(c.head),
      request: async (r: { method: string; params: [{ fromBlock: string; toBlock: string }] }) =>
        r.method === 'eth_getLogs'
          ? c.logs.filter((l) => Number(l.blockNumber) >= Number(r.params[0].fromBlock) && Number(l.blockNumber) <= Number(r.params[0].toBlock))
          : { timestamp: '0x69400000' },
    },
    api: {
      address: async (a: string) => {
        c.lookups.push(a);
        return { is_contract: a in c.creators, is_verified: false, creator_address_hash: c.creators[a] ?? null, name: null };
      },
    },
    dataClient: {
      request: async (r: { params: [{ to: string }] }) => (c.owners[r.params[0].to] ? `0x${'0'.repeat(24)}${c.owners[r.params[0].to]!.slice(2)}` : '0x'),
    },
  }) as unknown as RegistryDeps;

const slugOf = async (sql: Sql, onchainId: number) =>
  (await sql<{ slug: string }[]>`select slug from projects where onchain_project_id = ${onchainId}`)[0]?.slug;
const holderOf = async (sql: Sql, contract: string) =>
  (await sql<{ slug: string | null }[]>`select p.slug from contracts c left join projects p on p.id = c.project_id where c.address = ${contract}`)[0]?.slug;
const preindex = async (sql: Sql, slug: string, contracts: Record<string, string | null>) => {
  const [p] = await sql<{ id: number }[]>`insert into projects (slug, name) values (${slug}, ${slug}) returning id`;
  for (const [address, creator] of Object.entries(contracts)) {
    await sql`insert into contracts (address, project_id, creator_address) values (${address}, ${p!.id}, ${creator})`;
  }
  return p!.id;
};

dbTest('listener: an event that cannot be stored is parked; later registrations are still indexed', async (sql) => {
  const c = chain({ logs: [registered(1, ALICE, 'first', 100), registered(2, BOB, 'second', 200)] });
  // Any storage error will do: here, a rule that only the first project breaks.
  await sql`alter table projects add constraint only_for_this_test check (slug <> 'first')`;
  const r = await syncRegistry(deps(sql, c));
  assert.equal(r.failed, 1);
  assert.equal(await slugOf(sql, 2), 'second');
  const parked = await sql`select kind, onchain_id::int as id, block::int as block from registry_failed_events`;
  assert.deepEqual([...parked], [{ kind: 'registered', id: 1, block: 100 }]);

  // After a fix, replaying from before the event stores it and clears the record.
  await sql`alter table projects drop constraint only_for_this_test`;
  await sql`update registry_cursor set last_block = 50`;
  assert.equal((await syncRegistry(deps(sql, c))).failed, 0);
  assert.equal(await slugOf(sql, 1), 'first');
  assert.equal((await sql`select 1 from registry_failed_events`).length, 0);
});

dbTest('listener: odd metadata and milestone windows from the chain are handled, not fatal', async (sql) => {
  const c = chain({
    logs: [
      registered(1, ALICE, 'odd-text', 100, 'x\0y'),
      registered(2, ALICE, 'odd-window', 110),
      milestones(2, 2 ** 32 - 1, 110),
      registered(3, BOB, 'fine', 120),
      milestones(3, 90, 120),
    ],
  });
  const r = await syncRegistry(deps(sql, c));
  assert.equal(r.failed, 0);
  assert.equal(await slugOf(sql, 1), 'odd-text');
  const windows = await sql`select p.slug, m.window_days from milestones m join projects p on p.id = m.project_id`;
  assert.deepEqual([...windows], [{ slug: 'fine', window_days: 90 }]);
});

dbTest('listener: a lost database connection is not treated as a bad event', async (sql) => {
  const c = chain({ logs: [registered(1, ALICE, 'first', 100)] });
  const d = deps(sql, c);
  const down = Object.assign(new Error('write CONNECTION_CLOSED'), { code: 'CONNECTION_CLOSED' });
  const flaky = new Proxy(sql, { get: (t, k) => (k === 'begin' ? async () => Promise.reject(down) : Reflect.get(t, k)) }) as Sql;
  await assert.rejects(syncRegistry({ ...d, sql: flaky }), /CONNECTION_CLOSED/);
  assert.equal((await sql`select 1 from registry_cursor`).length, 0, 'the range is read again');
  assert.equal((await sql`select 1 from registry_failed_events`).length, 0);
  await syncRegistry(d);
  assert.equal(await slugOf(sql, 1), 'first');
});

dbTest("slug: a wallet with no claim to a pre-indexed page doesn't get its URL", async (sql) => {
  const page = await preindex(sql, 'known-dex', { [C1]: DEPLOYER });
  const c = chain({ logs: [registered(1, ALICE, 'known-dex', 100), listed(1, [C2], 100)], creators: { [C2]: ALICE } });
  await syncRegistry(deps(sql, c));
  const [kept] = await sql`select id, claimed from projects where slug = 'known-dex'`;
  assert.deepEqual({ ...kept }, { id: page, claimed: false });
  assert.equal(await slugOf(sql, 1), 'known-dex-1');
  assert.equal(await holderOf(sql, C2), 'known-dex-1');
  await syncRegistry(deps(sql, { ...c, head: 1100 }));
  assert.equal(await slugOf(sql, 1), 'known-dex-1', 'stable on later passes');
});

dbTest('slug: the deployer, or the on-chain owner, of a pre-indexed contract gets the page URL', async (sql) => {
  await preindex(sql, 'by-deployer', { [C1]: ALICE });
  await preindex(sql, 'by-owner', { [C2]: DEPLOYER });
  const c = chain({
    logs: [registered(1, ALICE, 'by-deployer', 100), listed(1, [C1], 100), registered(2, BOB, 'by-owner', 110), listed(2, [C2], 110)],
    owners: { [C2]: BOB },
  });
  await syncRegistry(deps(sql, c));
  assert.equal(await slugOf(sql, 1), 'by-deployer');
  assert.equal(await slugOf(sql, 2), 'by-owner');
  assert.equal(await holderOf(sql, C2), 'by-owner');
});

dbTest('slug: a project on an alternate URL gets its name once it qualifies', async (sql) => {
  await preindex(sql, 'known-dex', { [C1]: DEPLOYER });
  const c = chain({ logs: [registered(1, ALICE, 'known-dex', 100)] });
  await syncRegistry(deps(sql, c));
  assert.equal(await slugOf(sql, 1), 'known-dex-1');
  c.owners[C1] = ALICE; // the deployer handed the contract over
  await sql`update contracts set onchain_owner_checked_at = null`;
  await syncRegistry(deps(sql, c));
  assert.equal(await slugOf(sql, 1), 'known-dex');
  assert.equal(await holderOf(sql, C1), 'known-dex-unclaimed');
});

dbTest('slug: an alternate URL gives way to the project that registers that exact name', async (sql) => {
  await preindex(sql, 'known-dex', { [C1]: DEPLOYER });
  const c = chain({ logs: [registered(1, ALICE, 'known-dex', 100), registered(2, BOB, 'known-dex-1', 200)] });
  await syncRegistry(deps(sql, c));
  assert.equal(await slugOf(sql, 2), 'known-dex-1');
  const other = await slugOf(sql, 1);
  assert.ok(other && other !== 'known-dex-1' && other !== 'known-dex', `project 1 is still reachable, at ${other}`);
});

dbTest('claims: the current on-chain owner outranks the deployer, and the contract stays put', async (sql) => {
  const c = chain({
    logs: [registered(1, DEPLOYER, 'old-deployer', 100), listed(1, [C1], 100), registered(2, BOB, 'current-owner', 200), listed(2, [C1], 200)],
    creators: { [C1]: DEPLOYER },
    owners: { [C1]: BOB },
  });
  const seen: (string | null | undefined)[] = [];
  for (let i = 0; i < 4; i++) {
    await syncRegistry(deps(sql, c));
    seen.push(await holderOf(sql, C1));
  }
  assert.deepEqual(new Set(seen), new Set(['current-owner']));
});

dbTest('claims: an address that is not a contract is looked up with back-off, not on every pass', async (sql) => {
  const c = chain({ logs: [registered(1, ALICE, 'no-code', 100), listed(1, [C3], 100)] });
  for (let i = 0; i < 5; i++) await syncRegistry(deps(sql, { ...c, head: 1000 + i * 200 }));
  assert.equal(c.lookups.length, 1);
  await sql`update project_claims set next_check_at = now() - interval '1 second'`;
  c.creators[C3] = ALICE; // deployed since
  await syncRegistry(deps(sql, { ...c, head: 2000 }));
  assert.equal(await holderOf(sql, C3), 'no-code');
});

dbTest('owner refresh: an on-chain owner() that changed is picked up within the hour', async (sql) => {
  const c = chain({ logs: [registered(1, BOB, 'handover', 100), listed(1, [C1], 100)], creators: { [C1]: DEPLOYER }, owners: { [C1]: BOB } });
  const d = deps(sql, c);
  await syncRegistry(d);
  assert.equal(await contractOwner(d, C1), BOB);
  c.owners[C1] = ALICE;
  await refreshOwners(d);
  assert.equal((await sql`select onchain_owner from contracts`)[0]!.onchain_owner, BOB, 'checked less than an hour ago');
  await sql`update contracts set onchain_owner_checked_at = now() - interval '61 minutes'`;
  await refreshOwners(d);
  assert.equal((await sql`select onchain_owner from contracts`)[0]!.onchain_owner, ALICE);
});
