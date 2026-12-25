/**
 * Attester (§3, §6): the Verum backend key, the only caller of `snapshot` and `markMilestone`.
 *
 * Seals (daily, after 00:05 UTC): for every project claimed on the current registry, seal the last
 * complete UTC day D, once:
 *   1. D must really be complete: every contract synced past D's last block (explorer
 *      getblocknobytime), then the project is re-rolled so D's daily row is final.
 *   2. payload = sealPayload(D's daily_metrics row + D's cohort row), hash = keccak256(canonical JSON)
 *      (packages/shared/snapshot.ts, the same bytes the API serves and the browser re-hashes).
 *   3. The row goes into `snapshots` first (tx_hash null), then `snapshot(id, periodEnd, hash,
 *      organic, raw, txCount)` is sent; the receipt's hash is stored. The listener also records it
 *      from the Snapshot event. The contract rejects anything not strictly after `lastPeriodEnd`.
 *   A quiet day is sealed with zeros. Wallet and tx counts are D's daily row (Day 6 rule).
 *
 * Milestones: when a claimed project's current value (project_stats, MILESTONE_STAT_COLUMN) meets an
 * unreached target, `markMilestone(id, idx, value)` is sent with the value in the on-chain units
 * (floored, onboarding.ts). The registry re-checks value ≥ target.
 *
 * Owner decision 27 Nov: right after the mainnet deploy the attester seals the previous day
 * (26 Nov) for projects with a complete day, then daily at 00:05 UTC. That falls out of the rule
 * above: the last complete day is always yesterday once it's past 00:05.
 *
 * Integrity (§9): the attester never sends anything but these two calls, and its txs are counted
 * separately from user txs on Verum's own page.
 */
import {
  MILESTONE_STAT_COLUMN,
  WINNERS_DATE_UTC,
  milestoneClockStart,
  milestoneDeadline,
  encodeMilestoneTarget,
  encodeMilestoneValue,
  metricsHash,
  periodEndFromDate,
  sealPayload,
  signerRulesKey,
  verumRegistryAbi,
  EMPTY_SEAL_DAILY,
  type MilestoneMetric,
  type QieNetwork,
  type SealCohort,
  type SealDaily,
} from '@verum/shared';
import { z } from 'zod';
import { encodeFunctionData, formatEther, hexToBigInt, parseEther, type Hex, type PublicClient, type WalletClient } from 'viem';
import type { Sql } from './db';
import type { ExplorerApi } from './explorer/api';
import type { Logger } from './log';
import { DAY_MS, dayIndex, dayKey } from './metrics/model';
import { rollupProject, type RollupDeps } from './rollup';

/** Seals are written for the day that ended, from 00:05 UTC (§3). */
export const SEAL_AFTER_MS = 5 * 60_000;

export interface AttesterDeps {
  sql: Sql;
  /** Explorer on the DATA network (block-by-time for day boundaries). */
  api: Pick<ExplorerApi, 'client'>;
  rollup: RollupDeps;
  log: Logger;
  registry: { network: QieNetwork; address: Hex };
  /** Registry-network clients. */
  publicClient: Pick<
    PublicClient,
    'readContract' | 'simulateContract' | 'waitForTransactionReceipt' | 'getBalance' | 'request' | 'getTransactionReceipt' | 'getTransaction'
  >;
  wallet: WalletClient;
  /** Warn below this balance (QIE). */
  minBalanceQie: number | null;
}

/** The last complete UTC day that may be sealed at `nowMs`, as a day index. Pure. */
export const sealableDay = (nowMs: number): number => {
  const today = dayIndex(nowMs);
  return nowMs >= today * DAY_MS + SEAL_AFTER_MS ? today - 1 : today - 2;
};

/** Gas headroom over eth_estimateGas (1.25×). */
export const withGasHeadroom = (estimate: bigint): bigint => (estimate * 5n) / 4n;

/** After this many reverted txs the attester stops sending until the process restarts. */
export const MAX_REVERTS = 3;
let reverts = 0;

type AttesterCall =
  | { functionName: 'snapshot'; args: readonly [bigint, bigint, Hex, number, number, number] }
  | { functionName: 'markMilestone'; args: readonly [bigint, number, bigint] };

/**
 * Simulate, then send with an explicit gas limit from eth_estimateGas, then wait for the receipt.
 *
 * Found 29 Nov: QIE mainnet nodes answer eth_fillTransaction (which viem uses to prepare a
 * local-key tx, and inside estimateContractGas) with gas 22,300, while eth_estimateGas says ~52.6k
 * for a Seal. Every Seal ran out of gas (96 reverted txs). So the limit is always set by us, and
 * the raw RPC method is called so no viem helper can route it through eth_fillTransaction.
 */
const sendRegistryTx = async (d: AttesterDeps, call: AttesterCall, onSent?: (hash: Hex) => Promise<void>): Promise<Hex> => {
  if (reverts >= MAX_REVERTS) throw new Error(`attester stopped after ${reverts} reverted txs`);
  const account = d.wallet.account!;
  await d.publicClient.simulateContract({ account, address: d.registry.address, abi: verumRegistryAbi, ...call } as never);
  const data = encodeFunctionData({ abi: verumRegistryAbi, ...call } as never);
  const estimate = hexToBigInt(
    await d.publicClient.request({ method: 'eth_estimateGas', params: [{ from: account.address, to: d.registry.address, data }] }),
  );
  const tx = await d.wallet.sendTransaction({ account, chain: d.wallet.chain, to: d.registry.address, data, gas: withGasHeadroom(estimate) });
  // Recorded before waiting: if the receipt wait times out, the next pass knows a tx is in flight.
  await onSent?.(tx);
  const receipt = await d.publicClient.waitForTransactionReceipt({ hash: tx, timeout: 180_000 });
  if (receipt.status !== 'success') {
    reverts++;
    throw new Error(`${call.functionName} tx reverted (${reverts}/${MAX_REVERTS}): ${tx}, gas used ${receipt.gasUsed}`);
  }
  return tx;
};

export type SentTxState = 'success' | 'reverted' | 'pending' | 'dropped';

/** What became of a tx we broadcast earlier. */
export const sentTxState = async (d: Pick<AttesterDeps, 'publicClient'>, hash: Hex): Promise<SentTxState> => {
  try {
    const r = await d.publicClient.getTransactionReceipt({ hash });
    return r.status === 'success' ? 'success' : 'reverted';
  } catch {
    try {
      await d.publicClient.getTransaction({ hash });
      return 'pending';
    } catch {
      return 'dropped';
    }
  }
};

/**
 * Milestone deadline (owner decision 16 Dec 2026): the project's clock starts on its registration
 * day, never before the winners' date (milestoneClockStart). Pure.
 */
export const milestoneOpen = (nowMs: number, windowDays: number, clockStart: string = WINNERS_DATE_UTC): boolean =>
  nowMs < Date.parse(`${milestoneDeadline(clockStart, windowDays)}T00:00:00Z`);

const blockByTimeSchema = z.object({
  status: z.literal('1'),
  result: z.object({ blockNumber: z.string().regex(/^\d+$/) }),
});

const lastBlockOfDay = async (api: AttesterDeps['api'], day: number) =>
  Number(
    (
      await api.client.v1(
        { module: 'block', action: 'getblocknobytime', timestamp: ((day + 1) * DAY_MS) / 1000 - 1, closest: 'before' },
        blockByTimeSchema,
      )
    ).result.blockNumber,
  );

interface ClaimedProject {
  id: number;
  slug: string;
  onchain_id: string;
}

const claimedProjects = (d: AttesterDeps) => d.sql<ClaimedProject[]>`
  select id, slug, onchain_project_id::text as onchain_id from projects
  where claimed and registry_network = ${d.registry.network} and onchain_project_id is not null
  order by id`;

// ---------------------------------------------------------------- seals

const dailyRow = async (sql: Sql, projectId: number, day: string): Promise<SealDaily> => {
  const [r] = await sql<
    {
      raw_dau: number;
      organic_dau: number;
      new_wallets: number;
      returning_wallets: number;
      tx_count: number;
      success_rate: number | null;
      qie_volume: string;
      qusdc_volume: string;
      usd_volume: string | null;
      qie_usd: string | null;
      price_source: 'oracle' | 'explorer' | null;
    }[]
  >`
    select raw_dau, organic_dau, new_wallets, returning_wallets, tx_count, success_rate,
      qie_volume::text, qusdc_volume::text, usd_volume::text, qie_usd::text, price_source
    from daily_metrics where project_id = ${projectId} and day = ${day}`;
  if (!r) return { ...EMPTY_SEAL_DAILY };
  return { ...r, success_rate: r.success_rate === null ? null : Number(r.success_rate) };
};

const cohortRow = async (sql: Sql, projectId: number, day: string): Promise<SealCohort | null> => {
  const [c] = await sql<{ size: number; d1: number | null; d7: number | null; d30: number | null }[]>`
    select size, d1, d7, d30 from cohorts where project_id = ${projectId} and cohort_day = ${day}`;
  if (!c) return null;
  const n = (x: number | null) => (x === null ? null : Number(x));
  return { size: c.size, d1: n(c.d1), d7: n(c.d7), d30: n(c.d30) };
};

/**
 * Every contract of the project synced past `endBlock`, with its signer events read (signers.ts), so the
 * day's people are final too? (No contracts: nothing to seal.)
 */
const projectComplete = async (sql: Sql, projectId: number, endBlock: number) => {
  const rows = await sql<{ address: string; signer_rules: string | null; status: string | null; last: string | null }[]>`
    select c.address, c.signer_rules, sp.status, c.last_synced_block::text as last
    from contracts c left join sync_progress sp on sp.contract = c.address
    where c.project_id = ${projectId}`;
  return (
    rows.length > 0 &&
    rows.every((r) => r.status === 'synced' && r.last !== null && Number(r.last) >= endBlock && r.signer_rules === signerRulesKey(r.address))
  );
};

export const sealProjects = async (d: AttesterDeps, nowMs = Date.now()) => {
  const day = sealableDay(nowMs);
  const dayStr = dayKey(day);
  const periodEnd = periodEndFromDate(dayStr);
  const projects = await claimedProjects(d);
  if (!projects.length) return { sealed: 0, day: dayStr };

  let endBlock: number | null = null;
  let sealed = 0;
  for (const p of projects) {
    try {
      const [row] = await d.sql<{ tx_hash: string | null; sent_tx: string | null }[]>`
        select tx_hash, sent_tx from snapshots where project_id = ${p.id} and period_end = ${dayStr}`;
      if (row?.tx_hash) continue;
      const id = BigInt(p.onchain_id);
      const last = await d.publicClient.readContract({
        address: d.registry.address,
        abi: verumRegistryAbi,
        functionName: 'lastPeriodEnd',
        args: [id],
      });
      if (last >= periodEnd) continue; // sealed on-chain already (the listener fills tx_hash)

      // A Seal tx from an earlier pass that never confirmed (e.g. the receipt wait timed out):
      // never send a second one, and never rewrite the payload its hash was computed from.
      if (row?.sent_tx) {
        const state = await sentTxState(d, row.sent_tx as Hex);
        if (state === 'success') {
          await d.sql`update snapshots set tx_hash = ${row.sent_tx} where project_id = ${p.id} and period_end = ${dayStr}`;
          sealed++;
          continue;
        }
        if (state === 'pending') {
          d.log.info('seal waits: earlier tx still pending', { slug: p.slug, day: dayStr, tx: row.sent_tx });
          continue;
        }
        // reverted or dropped: nothing is on-chain for this day, so it can be sealed afresh.
        d.log.warn('earlier seal tx did not land; sealing again', { slug: p.slug, day: dayStr, tx: row.sent_tx, state });
        await d.sql`update snapshots set sent_tx = null where project_id = ${p.id} and period_end = ${dayStr} and tx_hash is null`;
      }

      endBlock ??= await lastBlockOfDay(d.api, day);
      if (!(await projectComplete(d.sql, p.id, endBlock))) {
        d.log.info('seal waits: day not fully synced', { slug: p.slug, day: dayStr, end_block: endBlock });
        continue;
      }
      // Make D's daily row final before hashing it.
      await rollupProject(d.rollup, p.id, nowMs);

      const daily = await dailyRow(d.sql, p.id, dayStr);
      if (daily.organic_dau > daily.raw_dau) {
        d.log.error('seal skipped: organic > raw (the registry would revert)', { slug: p.slug, day: dayStr });
        continue;
      }
      const payload = sealPayload({ slug: p.slug, onchainId: Number(p.onchain_id), periodEnd: dayStr, daily, cohort: await cohortRow(d.sql, p.id, dayStr) });
      const hash = metricsHash(payload);
      await d.sql`
        insert into snapshots (project_id, period_end, metrics_hash, payload)
        values (${p.id}, ${dayStr}, ${hash}, ${d.sql.json(payload as never)})
        on conflict (project_id, period_end) do update set metrics_hash = excluded.metrics_hash, payload = excluded.payload
        where snapshots.tx_hash is null and snapshots.sent_tx is null`;

      const tx = await sendRegistryTx(
        d,
        { functionName: 'snapshot', args: [id, periodEnd, hash, daily.organic_dau, daily.raw_dau, daily.tx_count] },
        async (sent) => {
          await d.sql`update snapshots set sent_tx = ${sent.toLowerCase()} where project_id = ${p.id} and period_end = ${dayStr}`;
        },
      );
      await d.sql`update snapshots set tx_hash = ${tx.toLowerCase()} where project_id = ${p.id} and period_end = ${dayStr}`;
      sealed++;
      d.log.info('sealed', { slug: p.slug, day: dayStr, hash, tx, organic: daily.organic_dau, raw: daily.raw_dau, txs: daily.tx_count });
    } catch (err) {
      d.log.error('seal failed', { slug: p.slug, day: dayStr, error: err instanceof Error ? err.message.split('\n')[0] : String(err) });
    }
  }
  return { sealed, day: dayStr };
};

// ---------------------------------------------------------------- milestones

/** markMilestone txs sent but not confirmed yet, by `projectId:idx`. The listener fills reached_at once mined. */
const milestoneInFlight = new Map<string, Hex>();

export const markMilestones = async (d: AttesterDeps, nowMs = Date.now()) => {
  const rows = await d.sql<
    {
      project_id: number;
      slug: string;
      onchain_id: string;
      idx: number;
      metric: MilestoneMetric;
      target: string;
      window_days: number;
      registered_at: Date | null;
    }[]
  >`
    select p.id as project_id, p.slug, p.onchain_project_id::text as onchain_id, m.idx, m.metric, m.target::text, m.window_days,
      p.registered_at
    from milestones m join projects p on p.id = m.project_id
    where m.reached_at is null and p.claimed and p.registry_network = ${d.registry.network}
      and p.onchain_project_id is not null
    order by p.id, m.idx`;
  let marked = 0;
  for (const m of rows) {
    if (!milestoneOpen(nowMs, m.window_days, milestoneClockStart(m.registered_at))) continue;
    const col = MILESTONE_STAT_COLUMN[m.metric];
    if (!col) continue;
    const [s] = await d.sql.unsafe(`select ${col}::text as v, score_provisional from project_stats where project_id = $1`, [m.project_id]);
    if (!s || s.v === null) continue;
    // D7 isn't measured yet while the score is provisional: never mark it from a placeholder.
    if (m.metric === 'd7_retention' && s.score_provisional) continue;
    const value = encodeMilestoneValue(m.metric, Number(s.v));
    let target: bigint;
    try {
      target = encodeMilestoneTarget(m.metric, Number(m.target));
    } catch {
      continue;
    }
    if (value < target) continue;
    const key = `${m.project_id}:${m.idx}`;
    const earlier = milestoneInFlight.get(key);
    if (earlier) {
      const state = await sentTxState(d, earlier);
      if (state === 'pending' || state === 'success') continue; // don't send a second one
      milestoneInFlight.delete(key);
    }
    try {
      const tx = await sendRegistryTx(d, { functionName: 'markMilestone', args: [BigInt(m.onchain_id), m.idx, value] }, async (sent) => {
        milestoneInFlight.set(key, sent);
      });
      milestoneInFlight.delete(key);
      await d.sql`
        update milestones set reached_at = now(), reached_tx = ${tx.toLowerCase()}
        where project_id = ${m.project_id} and idx = ${m.idx} and reached_at is null`;
      marked++;
      d.log.info('milestone marked', { slug: m.slug, idx: m.idx, metric: m.metric, value: value.toString(), tx });
    } catch (err) {
      d.log.error('markMilestone failed', { slug: m.slug, idx: m.idx, error: err instanceof Error ? err.message.split('\n')[0] : String(err) });
    }
  }
  return marked;
};

// ---------------------------------------------------------------- one pass

/** Postgres advisory-lock key for the attester ("VRMA"). */
const ATTESTER_LOCK = 0x56524d41;

/**
 * One attester at a time across processes. Hosts briefly run the old and the new deployment side
 * by side (Railway overlaps them on every redeploy); two attesters would both send the same Seal,
 * and the second tx would revert on `periodEnd > lastPeriodEnd` after paying gas. The lock is
 * session-level on a reserved connection, so a crashed process releases it with its connection.
 */
export const attest = async (d: AttesterDeps, nowMs = Date.now()) => {
  const conn = await d.sql.reserve();
  try {
    const [row] = await conn<{ ok: boolean }[]>`select pg_try_advisory_lock(${ATTESTER_LOCK}) as ok`;
    if (!row?.ok) {
      d.log.info('another attester holds the lock: skipping this pass');
      return { sealed: 0, marked: 0 };
    }
    try {
      return await attestLocked(d, nowMs);
    } finally {
      await conn`select pg_advisory_unlock(${ATTESTER_LOCK})`;
    }
  } finally {
    conn.release();
  }
};

const attestLocked = async (d: AttesterDeps, nowMs: number) => {
  const address = d.wallet.account!.address;
  if (reverts >= MAX_REVERTS) {
    d.log.error('attester stopped: too many reverted txs; fix the cause and restart the worker', { reverts });
    return { sealed: 0, marked: 0 };
  }
  const balance = await d.publicClient.getBalance({ address });
  if (balance === 0n) {
    d.log.error('attester has no QIE for gas: nothing sent', { address });
    return { sealed: 0, marked: 0 };
  }
  if (d.minBalanceQie !== null && balance < parseEther(String(d.minBalanceQie))) {
    d.log.warn('attester balance low', { address, balance_qie: formatEther(balance), min_qie: d.minBalanceQie });
  }
  const { sealed } = await sealProjects(d, nowMs);
  const marked = await markMilestones(d, nowMs);
  return { sealed, marked };
};

/** The on-chain `attester()` must be this key, or every call would revert. */
export const attesterMatches = async (d: Pick<AttesterDeps, 'publicClient' | 'registry' | 'wallet'>) => {
  const onchain = await d.publicClient.readContract({ address: d.registry.address, abi: verumRegistryAbi, functionName: 'attester' });
  return onchain.toLowerCase() === d.wallet.account!.address.toLowerCase();
};
