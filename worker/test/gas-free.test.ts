/**
 * People who act without sending the tx (packages/shared/signers.ts, 25 Dec 2026).
 * Expected values are worked out by hand in the comments, or read from the chain (the fixture).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOGS_PAGE_SIZE, SIGNER_SOURCES, explorerLogsResponseSchema, type ExplorerLogRow, type SignerVia } from '@verum/shared';
import { cohorts, organicSet, summarize } from '../src/metrics/compute';
import { chainCountCandidates, computeFlags } from '../src/metrics/flags';
import { DAY_MS, buildProjectTxs, type ProjectTx } from '../src/metrics/model';
import type { TxRow } from '../src/ingest/normalize';
import { fetchSigners, normalizeSigners, type TxSigner } from '../src/ingest/signers';
import { silentLog } from './fakes';

const T0 = Date.parse('2026-12-01T00:00:00Z');
const MIN = 60_000;
const APP = '0x000000000000000000000000000000000000aaaa';
const ADAPTER = '0x000000000000000000000000000000000000bbbb';
const RELAYER = '0x000000000000000000000000000000000000ffff';
const w = (i: number) => `0x${i.toString(16).padStart(40, '0')}`;
const apps = new Set([APP, ADAPTER]);

let n = 0;
const row = (from: string, ts = T0, p: Partial<TxRow> = {}): TxRow => ({
  hash: `0x${(++n).toString(16).padStart(64, '0')}`,
  kind: 'ext', log_index: -1, contract: APP, block: n, ts: new Date(ts), from_addr: from, to_addr: APP, origin_addr: from,
  nonce: 5, selector: '0x12345678', value_wei: '0', token: null, token_amount: null, success: true, gas_used: null, ...p,
});
const named = (r: TxRow, via: SignerVia, ...people: string[]): TxSigner[] =>
  people.map((signer, i) => ({ contract: APP, hash: r.hash, log_index: i, pos: 0, block: r.block, signer, via }));
const flagsOf = (txs: ProjectTx[], chain = new Map<string, number>()) =>
  computeFlags({ txs, creators: new Map(), owner: null, teamWallets: [], chainTxCount: chain });
const summaryOf = (txs: ProjectTx[], asOf: number, chain = new Map<string, number>()) => {
  const flags = flagsOf(txs, chain);
  const organic = organicSet(txs, flags);
  return { flags, ...summarize(txs, flags, organic, cohorts(txs, organic, asOf), new Map(), asOf) };
};

// ---------------------------------------------------------------- who counts

test('relayed request: the signer counts, the wallet that paid the gas does not', () => {
  const r = row(RELAYER);
  const [t] = buildProjectTxs([r], apps, named(r, 'key', w(1)));
  assert.deepEqual(t!.wallets, [w(1)]);
  assert.equal(t!.primary, w(1));
  assert.equal(t!.nonce, null, 'the nonce is the relayer’s');
  assert.equal(t!.relayer, RELAYER);
  assert.deepEqual([...t!.gasFree!], [[w(1), 'key']]);
});

test('co-signed sale: shop and customer both count, once each', () => {
  const r = row(RELAYER);
  const [t] = buildProjectTxs([r], apps, [...named(r, 'key', w(1), w(2)), ...named(r, 'key', w(1))]);
  assert.deepEqual(t!.wallets, [w(1), w(2)]);
});

test('someone who sends their own signed request counts as a sender, not as gas-free', () => {
  const r = row(w(1), T0, { nonce: 0 });
  const [t] = buildProjectTxs([r], apps, named(r, 'key', w(1)));
  assert.deepEqual(t!.wallets, [w(1)]);
  assert.equal(t!.nonce, 0);
  assert.equal(t!.relayer, undefined);
  assert.equal(t!.gasFree!.size, 0);
});

test('one-time key: who it paid counts; a payment to the project itself counts for nobody', () => {
  const a = row(w(90), T0, { nonce: 0 });
  const b = row(w(91), T0 + MIN, { nonce: 0 });
  const c = row(w(92), T0 + 2 * MIN, { nonce: 0 });
  const txs = buildProjectTxs([a, b, c], apps, [...named(a, 'payee', w(1)), ...named(b, 'payee', w(1)), ...named(c, 'payee', ADAPTER)]);
  assert.deepEqual(txs.map((t) => t.wallets), [[w(1)], [w(1)], []], 'three keys, one person');
  assert.deepEqual(txs.map((t) => t.nonce), [null, null, null], 'a throwaway key’s first tx says nothing about the person');
  assert.equal([...flagsOf(txs).keys()].length, 0, 'and its sender is not called a relayer');
  assert.equal(summaryOf(txs, T0 + DAY_MS).tx_count_30d, 3, 'the txs themselves still count');
});

test('QUSDC paid in still counts for the payer, but never brings the relayer back', () => {
  const qusdc = '0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5';
  const r = row(RELAYER);
  const pay = (from: string, i: number) => ({ ...row(from), hash: r.hash, kind: 'token' as const, log_index: i, origin_addr: RELAYER, token: qusdc, token_amount: '1000000' });
  const [t] = buildProjectTxs([r, pay(w(3), 5), pay(RELAYER, 6)], apps, named(r, 'key', w(1)));
  assert.deepEqual(t!.wallets, [w(1), w(3)]);
  assert.equal(t!.qusdcInRaw, 2_000_000n);
});

test('no reviewed event: the result is exactly what it was before', () => {
  const rows = [row(w(1)), row(w(2), T0 + MIN, { nonce: 0 }), row(w(1), T0 + 2 * MIN)];
  assert.deepEqual(buildProjectTxs(rows, apps, []), buildProjectTxs(rows, apps));
  const other = row(w(9));
  assert.deepEqual(buildProjectTxs(rows, apps, named(other, 'key', w(50))), buildProjectTxs(rows, apps), 'an event on a tx the project doesn’t have adds nobody');
  for (const t of buildProjectTxs(rows, apps)) assert.ok(!('gasFree' in t) && !('relayer' in t));
});

// ---------------------------------------------------------------- filter

test('the gas payer is flagged team, unless it also signed something as a person', () => {
  const a = row(RELAYER);
  const b = row(RELAYER, T0 + MIN);
  const own = row(RELAYER, T0 + 2 * MIN); // e.g. the server posting a score: no event
  const f = flagsOf(buildProjectTxs([a, b, own], apps, [...named(a, 'key', w(1)), ...named(b, 'key', w(2))]));
  assert.match(f.get(RELAYER)!.get('team')!, /^pays the gas for this app's users: sent 2 txs/);

  const helped = row(w(1)); // person 1 delivers person 2's action…
  const helper = row(RELAYER, T0 + MIN); // …and once acted gas-free too
  const g = flagsOf(buildProjectTxs([helped, helper], apps, [...named(helped, 'key', w(2)), ...named(helper, 'key', w(1))]));
  assert.equal(g.has(w(1)), false);
  assert.ok(g.get(RELAYER)!.has('team'));
});

/** `count` new gas-free accounts, one action each, evenly spread over `spanMs`. */
const crowd = (count: number, spanMs: number, from = 1000, ts = T0) => {
  const rows = Array.from({ length: count }, (_, k) => row(RELAYER, ts + Math.floor((k * spanMs) / Math.max(1, count - 1))));
  return { rows, signers: rows.flatMap((r, k) => named(r, 'smart_account', w(from + k))) };
};

test('burst: 10 new gas-free accounts within 10 minutes are flagged; 9 are not, nor 10 over a longer time', () => {
  const bursts = (count: number, span: number) => {
    const c = crowd(count, span);
    return [...flagsOf(buildProjectTxs(c.rows, apps, c.signers)).values()].filter((m) => m.has('burst')).length;
  };
  assert.equal(bursts(10, 9 * MIN), 10);
  assert.equal(bursts(9, 8 * MIN), 0);
  assert.equal(bursts(10, 11 * MIN), 0);
});

test('burst: gas-free accounts and first-time senders also add up to the general limit of 20', () => {
  const c = crowd(9, 8 * MIN);
  const senders = Array.from({ length: 11 }, (_, k) => row(w(2000 + k), T0 + k * 30_000, { nonce: 0 }));
  const f = flagsOf(buildProjectTxs([...c.rows, ...senders], apps, c.signers));
  assert.equal([...f.values()].filter((m) => m.has('burst')).length, 20);
});

test('a key that has sent txs elsewhere on QIE is not new; an unknown count is not held against it', () => {
  const rows = Array.from({ length: 10 }, (_, k) => row(RELAYER, T0 + k * MIN * 0.9));
  const signers = rows.flatMap((r, k) => named(r, 'key', w(3000 + k)));
  const txs = buildProjectTxs(rows, apps, signers);
  const chain = (v: number) => new Map(rows.map((_, k) => [w(3000 + k), v]));
  const burst = (m: Map<string, number>) => [...flagsOf(txs, m).values()].filter((x) => x.has('burst')).length;
  assert.equal(burst(chain(0)), 10);
  assert.equal(burst(chain(4)), 0);
  assert.equal(burst(new Map()), 0);
  assert.equal(chainCountCandidates(txs).length, 10, 'so their counts are looked up');
  const c = crowd(10, 9 * MIN);
  assert.equal(chainCountCandidates(buildProjectTxs(c.rows, apps, c.signers)).length, 0, 'a smart account can’t send, so nothing to look up');
});

test('fresh_single: one gas-free action and nothing else, still organic; a second action clears it', () => {
  const a = row(RELAYER);
  const b = row(RELAYER, T0 + MIN);
  const b2 = row(RELAYER, T0 + 2 * MIN);
  const txs = buildProjectTxs([a, b, b2], apps, [...named(a, 'smart_account', w(1)), ...named(b, 'smart_account', w(2)), ...named(b2, 'smart_account', w(2))]);
  const f = flagsOf(txs);
  assert.ok(f.get(w(1))!.has('fresh_single'));
  assert.equal(f.has(w(2)), false);
  assert.ok(organicSet(txs, f).has(w(1)));
});

// ---------------------------------------------------------------- making signers up

test('inflation: a look-alike contract gains nothing; a run of made-up accounts on a reviewed one is flagged', async () => {
  let asked = 0;
  const api = { logs: async () => { asked++; return [] as ExplorerLogRow[]; } };
  assert.deepEqual(await fetchSigners(api, '0x000000000000000000000000000000000000dead', 0, 100, 'normal', silentLog), []);
  assert.equal(asked, 0, 'an unlisted contract’s events are never read');

  const c = crowd(500, 30 * MIN);
  const s = summaryOf(buildProjectTxs(c.rows, apps, c.signers), T0 + DAY_MS);
  assert.equal(s.raw_mau, 500);
  assert.equal(s.organic_mau, 0);
  // The known limit, written down: one new account every 2 minutes passes, as slowly made wallets do.
  const slow = crowd(50, 49 * 2 * MIN);
  assert.equal(summaryOf(buildProjectTxs(slow.rows, apps, slow.signers), T0 + DAY_MS).organic_mau, 50);
});

// ---------------------------------------------------------------- reading the explorer

const ENTRYPOINT = SIGNER_SOURCES.find((s) => s.project === 'Tapname')!;
const logRow = (block: number, account: string, hash: string, index = '0x'): unknown => ({
  address: ENTRYPOINT.contract, blockNumber: `0x${block.toString(16)}`, logIndex: index, transactionHash: hash, timeStamp: '0x6b0bfa78',
  gasPrice: '0x1', gasUsed: '0x1', transactionIndex: '0x', data: '0x',
  topics: [ENTRYPOINT.topic0, `0x${'1'.repeat(64)}`, `0x${account.slice(2).padStart(64, '0')}`, `0x${'0'.repeat(64)}`],
});

test('explorer log rows: hex numbers, a bare "0x" is zero, hashes and addresses come out lowercase', () => {
  const [r] = explorerLogsResponseSchema.parse({ status: '1', message: 'OK', result: [logRow(255, w(0xabc), `0x${'AB'.repeat(32)}`)] }).result!;
  assert.deepEqual(normalizeSigners(ENTRYPOINT, r!), [
    { contract: ENTRYPOINT.contract, hash: `0x${'ab'.repeat(32)}`, log_index: 0, pos: 0, block: 255, signer: w(0xabc), via: 'smart_account' },
  ]);
});

test('paging: more than one page of logs is read once each, re-reading the boundary block', async () => {
  const total = LOGS_PAGE_SIZE * 2 + 7;
  const all = explorerLogsResponseSchema.parse({
    status: '1', message: 'OK',
    result: Array.from({ length: total }, (_, i) => logRow(10 + Math.floor(i / 3), w(i + 1), `0x${(i + 1).toString(16).padStart(64, '0')}`, `0x${(i % 3).toString(16)}`)),
  }).result!;
  const starts: number[] = [];
  const api = {
    logs: async (_a: string, _t: string, r: { startblock: number; endblock: number }) => {
      starts.push(r.startblock);
      return all.filter((l) => l.blockNumber >= r.startblock && l.blockNumber <= r.endblock).slice(0, LOGS_PAGE_SIZE);
    },
  };
  const got = await fetchSigners(api, ENTRYPOINT.contract, 0, 1_000_000, 'normal', silentLog);
  assert.equal(got.length, total);
  assert.equal(new Set(got.map((s) => s.signer)).size, total);
  assert.equal(starts.length, 3);
});

// ---------------------------------------------------------------- the winners' real data

const fx = JSON.parse(readFileSync(new URL('./fixtures/gas-free-2026-12-25.json', import.meta.url), 'utf8')) as {
  as_of: string;
  tapname: { rows: string[] };
  veriga_sales: { rows: string[] };
  veriga_forwards: { rows: string[] };
};
const asOf = Date.parse(fx.as_of);
const addr = (cut: string) => `0x${cut.padEnd(40, '0')}`;
const at = (hex: string) => Number.parseInt(hex, 16) * 1000;
/** Every signer as new as possible (nothing sent anywhere): the strictest reading. */
const allNew = (signers: readonly TxSigner[]) => new Map(signers.map((s) => [s.signer, 0]));

test('Veriga, 25 Dec: the people behind its confirmed sales and forwards count, its server does not', () => {
  const rows: TxRow[] = [];
  const signers: TxSigner[] = [];
  for (const [t, shop, customer, method] of fx.veriga_sales.rows.map((l) => l.split(' '))) {
    const confirmed = method === '2';
    const r = row(confirmed ? RELAYER : addr(customer!), at(t!));
    rows.push(r);
    if (confirmed) signers.push(...named(r, 'key', addr(shop!), addr(customer!)));
  }
  for (const [t, signer] of fx.veriga_forwards.rows.map((l) => l.split(' '))) {
    const r = row(RELAYER, at(t!));
    rows.push(r);
    signers.push(...named(r, 'key', addr(signer!)));
  }
  // The rest of what other wallets sent in those 30 days: two shops that registered themselves.
  rows.push(row(addr('c2c360'), Date.parse('2026-11-26T07:57:18Z')), row(addr('0adb3d'), Date.parse('2026-12-01T04:24:21Z')));
  rows.push(row(RELAYER, asOf - 60 * MIN)); // its server also posts scores, with no event

  const before = summaryOf(buildProjectTxs(rows, apps), asOf);
  const after = summaryOf(buildProjectTxs(rows, apps, signers), asOf, allNew(signers));
  // What Verum showed live that evening: its server, two shops and one customer who paid from their own wallet.
  assert.deepEqual([before.raw_mau, before.organic_mau, before.organic_wau], [4, 4, 1]);
  assert.deepEqual([after.raw_mau, after.organic_mau, after.raw_wau, after.organic_wau], [75, 74, 8, 7]);
  assert.ok(after.flags.get(RELAYER)!.has('team'));
  assert.equal(after.flag_counts.burst, 0);
  assert.equal(after.tx_count_30d, before.tx_count_30d, 'transactions are not affected');
});

test('Tapname, 25 Dec: its passkey accounts count, except the two runs of 10 made at an even pace', () => {
  const rows = fx.tapname.rows.map((l) => row(RELAYER, at(l.split(' ')[0]!)));
  const signers = rows.flatMap((r, i) => named(r, 'smart_account', addr(fx.tapname.rows[i]!.split(' ')[1]!)));
  const before = summaryOf(buildProjectTxs(rows, apps), asOf);
  const after = summaryOf(buildProjectTxs(rows, apps, signers), asOf);
  assert.deepEqual([before.raw_mau, before.organic_mau], [1, 1]);
  assert.deepEqual([after.raw_mau, after.organic_mau, after.gas_free_mau], [40, 20, 20]);
  assert.equal(after.flag_counts.burst, 20);
});
