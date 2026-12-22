import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLAIM_RANK,
  claimRank,
  decodeMetadataURI,
  decodeMilestoneTarget,
  encodeMetadataURI,
  encodeMilestoneTarget,
  encodeMilestoneValue,
  ownershipProofMessage,
  toMilestoneArgs,
} from './onboarding';
import { decodeMilestoneMetric } from './registry';
import { milestoneDeadline } from './metrics';
import { isCleanText, milestoneInputSchema, projectMetadataSchema, safeHttpUrl } from './schemas';

test('milestone targets: counts and USD as integers, D7 in basis points', () => {
  assert.equal(encodeMilestoneTarget('organic_wau', 25), 25n);
  assert.equal(encodeMilestoneTarget('usd_volume_30d', 10_000.4), 10_000n);
  assert.equal(encodeMilestoneTarget('d7_retention', 0.2), 2000n);
  assert.equal(decodeMilestoneTarget('d7_retention', 2000n), 0.2);
  assert.equal(decodeMilestoneTarget('cumulative_wallets', 100n), 100);
  assert.throws(() => encodeMilestoneTarget('organic_wau', 0));
  assert.throws(() => encodeMilestoneTarget('d7_retention', 20)); // a percent, not a ratio
  assert.throws(() => encodeMilestoneTarget('organic_wau', 0.4)); // rounds to 0
});

test('markMilestone values are floored, so 19.99% never reaches a 20% target', () => {
  assert.equal(encodeMilestoneValue('d7_retention', 0.19999), 1999n);
  assert.equal(encodeMilestoneValue('usd_volume_30d', 9_999.99), 9_999n);
  assert.equal(encodeMilestoneValue('organic_wau', 25), 25n);
});

test('toMilestoneArgs pads to 3 slots; unset slots are all zero (registry rule)', () => {
  const args = toMilestoneArgs([{ metric: 'organic_mau', target: 50, window_days: 90 }]);
  assert.equal(args.length, 3);
  assert.equal(decodeMilestoneMetric(args[0].metric), 'organic_mau');
  assert.equal(args[0].target, 50n);
  assert.equal(args[0].windowDays, 90);
  for (const empty of [args[1], args[2]]) {
    assert.equal(BigInt(empty.metric), 0n);
    assert.equal(empty.target, 0n);
    assert.equal(empty.windowDays, 0);
  }
  assert.throws(() => toMilestoneArgs(Array(4).fill({ metric: 'organic_wau', target: 1, window_days: 90 })));
});

test('metadataURI round-trips; bad or foreign URIs decode to null', () => {
  const meta = {
    name: 'Ünïcode Dex',
    track: 5,
    repo: 'https://github.com/x/y',
    team_wallets: ['0x7bb1c5aab342892829e7d845bf094ca4a3a12465' as const],
  };
  const uri = encodeMetadataURI(meta);
  assert.ok(uri.startsWith('data:application/json;base64,'));
  assert.deepEqual(decodeMetadataURI(uri), meta);
  assert.deepEqual(decodeMetadataURI('{"name":"A","track":5}'), { name: 'A', track: 5, team_wallets: [] });
  assert.equal(decodeMetadataURI('https://example.com/meta.json'), null);
  assert.equal(decodeMetadataURI('data:application/json;base64,!!!'), null);
  assert.equal(decodeMetadataURI('{"name":"","track":5}'), null);
});

test('ownership proof message binds contract, project, owner and registry, checksummed', () => {
  const msg = ownershipProofMessage({
    chainId: 1983,
    registry: '0xf5b151fccf3c4b79345643f634f29a584d461390',
    projectId: 7,
    slug: 'qiedex',
    contract: '0x08cd2e72e156d8563b4351eb4065c262a9f553ef',
    owner: '0x7bb1c5aab342892829e7d845bf094ca4a3a12465',
  });
  assert.match(msg, /^Verum ownership proof\n/);
  assert.ok(msg.includes('0x08cd2e72e156D8563B4351eb4065C262A9f553Ef'));
  assert.ok(msg.includes('"qiedex" (#7), owned by 0x7bb1c5aaB342892829e7d845bF094CA4a3a12465'));
  assert.ok(msg.endsWith('Registry: 0xF5B151fCcf3C4b79345643f634f29A584d461390\nChain: 1983'));
});

test('metadata links: only http(s); a bad link is dropped without losing the rest (16 Dec review)', () => {
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('data:text/html,<b>x</b>'), null);
  assert.equal(safeHttpUrl('https://verum.example/p'), 'https://verum.example/p');
  assert.equal(projectMetadataSchema.safeParse({ name: 'x', track: 5, site: 'javascript:alert(1)' }).success, false);
  const m = decodeMetadataURI(JSON.stringify({ name: 'Proj', track: 5, site: 'javascript:alert(1)', repo: 'https://github.com/a/b', logo: 7 }));
  assert.deepEqual(m, { name: 'Proj', track: 5, repo: 'https://github.com/a/b', team_wallets: [] });
});

test('claim rank: control beats having deployed it once; a proof counts while the deployer is in control (22 Dec review)', () => {
  const kept = { creator: '0xdep', onchainOwner: null };
  const handedOver = { creator: '0xdep', onchainOwner: '0xnew' };
  assert.equal(claimRank('0xdep', kept, false), CLAIM_RANK.controls);
  assert.equal(claimRank('0xdep', handedOver, false), CLAIM_RANK.former);
  assert.equal(claimRank('0xnew', handedOver, false), CLAIM_RANK.controls);
  assert.equal(claimRank('0xother', kept, false), CLAIM_RANK.none);
  assert.equal(claimRank(null, kept, false), CLAIM_RANK.none);
  assert.equal(claimRank('0xother', kept, true), CLAIM_RANK.assigned);
  assert.ok(claimRank('0xother', handedOver, true) < CLAIM_RANK.controls, 'an old deployer cannot sign away what it handed over');
});

test('metadata text: no control or direction-changing characters (22 Dec review)', () => {
  assert.equal(isCleanText('Verum — déjà vu 真'), true);
  for (const bad of ['a\0b', 'a\nb', 'a\u202Eb', 'a\u2066b']) assert.equal(isCleanText(bad), false, JSON.stringify(bad));
  assert.equal(projectMetadataSchema.safeParse({ name: 'evil\u202Eknil', track: 5, team_wallets: [] }).success, false);
});

test('milestone windows: 1 to 3650 days; the deadline of any stored window is a valid date (22 Dec review)', () => {
  const m = (window_days: number) => ({ metric: 'organic_wau' as const, target: 10, window_days });
  assert.equal(milestoneInputSchema.safeParse(m(3650)).success, true);
  assert.equal(milestoneInputSchema.safeParse(m(3651)).success, false);
  assert.throws(() => toMilestoneArgs([m(3651)]));
  for (const w of [-5, 0, 90, 2 ** 31, 2 ** 32 - 1]) assert.match(milestoneDeadline('2026-12-10', w), /^\d{4}-\d{2}-\d{2}$/);
});
