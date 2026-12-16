import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeMetadataURI, toMilestoneArgs, verumRegistryAbi } from '@verum/shared';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Hex, type Log } from 'viem';
import { decideClaim } from '../src/registry/claims';
import { decodeRegistryLogs } from '../src/registry/events';
import { rollupInputsKey } from '../src/rollup';

const REGISTRY = '0xf5b151fccf3c4b79345643f634f29a584d461390';
const OWNER = '0x7bb1c5aaB342892829e7d845bF094CA4a3a12465';

/** A log exactly as viem's getLogs returns it, built with the registry ABI. */
const makeLog = (eventName: string, args: Record<string, unknown>, block: number, logIndex: number): Log => {
  const item = getAbiItem({ abi: verumRegistryAbi, name: eventName as never }) as unknown as {
    inputs: { name: string; type: string; indexed?: boolean; components?: unknown }[];
  };
  const topics = encodeEventTopics({ abi: verumRegistryAbi, eventName: eventName as never, args: args as never }) as Hex[];
  const dataInputs = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(dataInputs as never, dataInputs.map((i) => args[i.name]) as never);
  return {
    address: REGISTRY,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockNumber: BigInt(block),
    logIndex,
    transactionHash: `0x${String(block).padStart(4, '0')}${'ab'.repeat(30)}` as Hex,
    transactionIndex: 0,
    blockHash: `0x${'00'.repeat(32)}`,
    removed: false,
  } as Log;
};

test('decodes every registry event, sorted by (block, logIndex); foreign logs are skipped', () => {
  const uri = encodeMetadataURI({ name: 'Demo', track: 5, team_wallets: [] });
  const milestones = toMilestoneArgs([
    { metric: 'd7_retention', target: 0.2, window_days: 90 },
    { metric: 'usd_volume_30d', target: 10_000, window_days: 90 },
  ]);
  const logs = [
    makeLog('MilestonesSet', { id: 1n, milestones }, 10, 2),
    makeLog('ContractsAdded', { id: 1n, contracts: ['0x08cd2e72e156D8563B4351eb4065C262A9f553Ef'] }, 10, 1),
    makeLog('ProjectRegistered', { id: 1n, owner: OWNER, slug: 'demo', metadataURI: uri }, 10, 0),
    makeLog('Watched', { id: 1n, user: OWNER, on: true }, 12, 0),
    makeLog('MilestoneReached', { id: 1n, idx: 1, value: 12_000n, at: 1_795_000_000n }, 11, 0),
    makeLog('OwnershipTransferred', { id: 1n, previousOwner: OWNER, newOwner: '0x0000000000000000000000000000000000000001' }, 13, 0),
    { ...makeLog('Watched', { id: 1n, user: OWNER, on: false }, 14, 0), topics: [`0x${'11'.repeat(32)}`] as [Hex] },
  ];
  const ev = decodeRegistryLogs(logs);
  assert.deepEqual(ev.map((e) => e.kind), ['registered', 'contracts', 'milestones', 'reached', 'watched', 'owner']);

  const reg = ev[0]!;
  assert.ok(reg.kind === 'registered');
  assert.equal(reg.owner, OWNER.toLowerCase());
  assert.equal(reg.slug, 'demo');
  assert.equal(reg.metadataURI, uri);

  const c = ev[1]!;
  assert.ok(c.kind === 'contracts');
  assert.deepEqual(c.contracts, ['0x08cd2e72e156d8563b4351eb4065c262a9f553ef']); // stored lowercase (§12)

  const m = ev[2]!;
  assert.ok(m.kind === 'milestones');
  // Targets come back in display units: D7 as a ratio, USD as dollars. Unset slot 2 is dropped.
  assert.deepEqual(m.milestones, [
    { idx: 0, metric: 'd7_retention', target: 0.2, windowDays: 90, reachedAt: 0 },
    { idx: 1, metric: 'usd_volume_30d', target: 10_000, windowDays: 90, reachedAt: 0 },
  ]);
  assert.deepEqual(m.unknownSlots, []);

  const r = ev[3]!;
  assert.ok(r.kind === 'reached' && r.idx === 1 && r.value === 12_000n && r.at === 1_795_000_000);
});

test('claim rule: only the deployer, the on-chain owner or a creator proof takes a tracked contract', () => {
  const base = { projectId: 2, owner: '0xowner', hasProof: false };
  assert.deepEqual(decideClaim({ ...base, current: null }), { action: 'track' });
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 2, creator: null, holderClaimed: true } }), { action: 'keep' });
  // pre-indexed (unclaimed) page: no longer yields to just anyone (owner decision 16 Dec)…
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 9, creator: '0xother', holderClaimed: false } }), { action: 'held', by: 9 });
  assert.deepEqual(decideClaim({ ...base, current: { projectId: null, creator: null, holderClaimed: false } }), { action: 'held', by: null });
  // …only to its deployer, its on-chain owner() (deployer handed it over) or a creator-signed proof
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 9, creator: '0xowner', holderClaimed: false } }), { action: 'move', from: 9 });
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 9, creator: '0xother', onchainOwner: '0xowner', holderClaimed: false } }), { action: 'move', from: 9 });
  assert.deepEqual(decideClaim({ ...base, hasProof: true, current: { projectId: 9, creator: '0xother', holderClaimed: false } }), { action: 'move', from: 9 });
  // claimed holder: the same rule
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 9, creator: '0xother', holderClaimed: true } }), { action: 'held', by: 9 });
  assert.deepEqual(decideClaim({ ...base, current: { projectId: 9, creator: '0xowner', holderClaimed: true } }), { action: 'move', from: 9 });
  assert.deepEqual(decideClaim({ ...base, hasProof: true, current: { projectId: 9, creator: '0xother', holderClaimed: true } }), { action: 'move', from: 9 });
  // unknown creator / owner never matches a null owner
  assert.deepEqual(decideClaim({ ...base, owner: null, current: { projectId: 9, creator: null, onchainOwner: null, holderClaimed: false } }), { action: 'held', by: 9 });
});

test('rollup inputs key changes with owner, team wallets or contracts, not with their order', () => {
  const contracts = [
    { address: '0xb', creator_address: '0xc' },
    { address: '0xa', creator_address: null },
  ];
  const k = rollupInputsKey('0xo', ['0x2', '0x1'], contracts);
  assert.equal(k, rollupInputsKey('0xo', ['0x1', '0x2'], [...contracts].reverse()));
  assert.notEqual(k, rollupInputsKey('0xp', ['0x1', '0x2'], contracts));
  assert.notEqual(k, rollupInputsKey('0xo', ['0x1'], contracts));
  assert.notEqual(k, rollupInputsKey('0xo', ['0x1', '0x2'], contracts.slice(0, 1)));
});
