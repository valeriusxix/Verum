/**
 * Attester (§3, §6): the Verum backend key, the only caller of `snapshot` and `markMilestone`.
 *
 * Seals (daily, after 00:05 UTC): for every project claimed on the current registry whose contracts
 * are all owner-verified, seal the last complete UTC day D, once:
 *   1. D must really be complete: every contract synced past D's last block (explorer
 *      getblocknobytime), then the project is re-rolled so D's daily row is final.
 *   2. payload = sealPayload(D's daily_metrics row + D's cohort row), hash = keccak256(canonical JSON)
 *      (packages/shared/snapshot.ts, the same bytes the API serves and the browser re-hashes).
 *   3. The row goes into `snapshots` first (tx_hash null), then `snapshot(id, periodEnd, hash,
 *      organic, raw, txCount)` is sent; the receipt's hash is stored. The listener also records it
 *      from the Snapshot event. The contract rejects anything not strictly after `lastPeriodEnd`.
 *   A quiet day is sealed with zeros. Wallet and tx counts are D's daily row (Day 6 rule).
 *   Days missed while the attester was down are sealed first, oldest first, up to SEAL_CATCH_UP_DAYS.
 *
 * Milestones: when a claimed project's current value (project_stats, MILESTONE_STAT_COLUMN) meets an
 * unreached target, `markMilestone(id, idx, value)` is sent with the value in the on-chain units
 * (floored, onboarding.ts). The registry re-checks value ≥ target.
 *
 * Owner decision 27 Nov: right after the mainnet deploy the attester seals the previous day
 * (26 Nov) for projects with a complete day, then daily at 00:05 UTC. That falls out of the rule
 * above: the last complete day is always yesterday once it's past 00:05.
 *
 * Limits (22 Dec 2026 review). Registering costs a wallet one tx, but a Seal costs Verum gas every
 * day, and a project owner can make a milestone mark revert by editing the milestone first. So:
 *   - only owner-verified projects get Seals and marks;
 *   - all txs share a daily budget, and marks may use at most a quarter of it;
 *   - a project gets at most MAX_MARKS_PER_DAY marks a day, and none for a day after one reverts;
 *   - only reverted SEALS can stop the attester (owners can't influence those), and only when
 *     they hit several projects. One project's reverts never stop another's Seals.
 * The counts come from the `attester_txs` table, so a restart doesn't reset the budget.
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
  /** Most txs sent in any 24 hours. */
  maxTxsPerDay: number;
}

/** The last complete UTC day that may be sealed at `nowMs`, as a day index. Pure. */
export const sealableDay = (nowMs: number): number => {
  const today = dayIndex(nowMs);
  return nowMs >= today * DAY_MS + SEAL_AFTER_MS ? today - 1 : today - 2;
};

/** Gas headroom over eth_estimateGas (1.25×). */
export const withGasHeadroom = (estimate: bigint): bigint => (estimate * 5n) / 4n;

/** Seals reverting on this many projects within a day mean the attester itself is broken: stop sending. */
export const BREAKER_PROJECTS = 3;
/** A project whose Seal reverted is left alone for this long. */
export const SEAL_RETRY_MS = 6 * 3_600_000;
export const MAX_MARKS_PER_DAY = 3;
/** Share of the daily budget that milestone marks may use; the rest stays free for Seals. */
const MARKS_SHARE = 0.25;
/** Missed days sealed after an outage. The registry only takes days in order, so older gaps stay. */
export const SEAL_CATCH_UP_DAYS = 7;
/** After a mark is mined, the listener needs a moment to record it. */
const MARK_SETTLE_MS = 3_600_000;

type TxKind = 'snapshot' | 'markMilestone';
type AttesterTxStatus = 'sent' | 'success' | 'reverted' | 'dropped';

export interface AttesterTx {
  project_id: number | null;
  kind: TxKind;
  idx: number | null;
  status: AttesterTxStatus;
  sent_at: Date;
}

/** Restarting the worker is how the operator clears the breaker after a fix. */
const startedAt = Date.now();

/** What may still be sent, from the last 24 h of attester txs. Pure. */
export const attesterLimits = (txs: readonly AttesterTx[], maxTxsPerDay: number, nowMs: number, sinceMs = startedAt) => {
  const recent = txs.filter((t) => nowMs - t.sent_at.getTime() < DAY_MS);
  const marks = recent.filter((t) => t.kind === 'markMilestone');
  const age = (t: AttesterTx) => nowMs - t.sent_at.getTime();
  const revertedSeals = recent.filter((t) => t.kind === 'snapshot' && t.status === 'reverted');
  return {
    left: Math.max(0, maxTxsPerDay - recent.length),
    marksLeft: Math.max(0, Math.floor(maxTxsPerDay * MARKS_SHARE) - marks.length),
    broken: new Set(revertedSeals.filter((t) => t.sent_at.getTime() >= sinceMs).map((t) => t.project_id)).size >= BREAKER_PROJECTS,
    sealPaused: (projectId: number) => revertedSeals.some((t) => t.project_id === projectId && age(t) < SEAL_RETRY_MS),
    markPaused: (projectId: number, idx: number) => {
      const own = marks.filter((t) => t.project_id === projectId);
      return (
        own.length >= MAX_MARKS_PER_DAY ||
        own.some((t) => t.status === 'reverted') ||
        own.some((t) => t.idx === idx && (t.status === 'sent' || (t.status === 'success' && age(t) < MARK_SETTLE_MS)))
      );
    },
  };
};

const loadLimits = async (d: AttesterDeps, nowMs: number) =>
  attesterLimits(
    await d.sql<AttesterTx[]>`
      select project_id, kind, idx, status, sent_at from attester_txs where sent_at > ${new Date(nowMs - DAY_MS)}`,
    d.maxTxsPerDay,
    nowMs,
  );

/** Finds out what became of txs whose receipt never arrived in an earlier pass. */
const settleTxs = async (d: AttesterDeps) => {
  const open = await d.sql<{ tx_hash: string }[]>`select tx_hash from attester_txs where status = 'sent' order by sent_at limit 50`;
  for (const t of open) {
    const state = await sentTxState(d, t.tx_hash as Hex);
    if (state !== 'pending') await d.sql`update attester_txs set status = ${state} where tx_hash = ${t.tx_hash}`;
  }
};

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
const sendRegistryTx = async (
  d: AttesterDeps,
  call: AttesterCall,
  target: { projectId: number; idx?: number; nowMs: number },
  onSent?: (hash: Hex) => Promise<void>,
): Promise<Hex> => {
  const account = d.wallet.account!;
  await d.publicClient.simulateContract({ account, address: d.registry.address, abi: verumRegistryAbi, ...call } as never);
  const data = encodeFunctionData({ abi: verumRegistryAbi, ...call } as never);
  const estimate = hexToBigInt(
    await d.publicClient.request({ method: 'eth_estimateGas', params: [{ from: account.address, to: d.registry.address, data }] }),
  );
  const tx = await d.wallet.sendTransaction({ account, chain: d.wallet.chain, to: d.registry.address, data, gas: withGasHeadroom(estimate) });
  // Recorded before waiting: if the receipt wait times out, the next pass knows a tx is in flight.
  await d.sql`
    insert into attester_txs (tx_hash, project_id, kind, idx, sent_at)
    values (${tx.toLowerCase()}, ${target.projectId}, ${call.functionName}, ${target.idx ?? null}, ${new Date(target.nowMs)})
    on conflict do nothing`;
  await onSent?.(tx);
  const receipt = await d.publicClient.waitForTransactionReceipt({ hash: tx, timeout: 180_000 });
  await d.sql`update attester_txs set status = ${receipt.status} where tx_hash = ${tx.toLowerCase()}`;
  if (receipt.status !== 'success') throw new Error(`${call.functionName} tx reverted: ${tx}, gas used ${receipt.gasUsed}`);
  return tx;
};

export type SentTxState = 'success' | 'reverted' | 'pending' | 'dropped';

/** viem's "could not be found"; any other error means the node didn't answer, which says nothing about the tx. */
const isNotFound = (err: unknown) => /not (be )?found/i.test(err instanceof Error ? err.message : String(err));

/** What became of a tx we broadcast earlier. If the node can't say, it counts as pending: never send twice on a guess. */
export const sentTxState = async (d: Pick<AttesterDeps, 'publicClient'>, hash: Hex): Promise<SentTxState> => {
  try {
    const r = await d.publicClient.getTransactionReceipt({ hash });
    return r.status === 'success' ? 'success' : 'reverted';
  } catch (err) {
    if (!isNotFound(err)) return 'pending';
    try {
      await d.publicClient.getTransaction({ hash });
      return 'pending';
    } catch (txErr) {
      return isNotFound(txErr) ? 'dropped' : 'pending';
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

/**
 * Projects the attester works for: claimed on this registry, not hidden, and every contract is
 * owner-verified (the same rule as `owner_verified` in api/src/repo.ts). Oldest first, so if the
 * daily budget runs out, the newest registrations are the ones that wait.
 */
const attestedProjects = (d: AttesterDeps) => d.sql<ClaimedProject[]>`
  select p.id, p.slug, p.onchain_project_id::text as onchain_id from projects p
  where p.claimed and p.registry_network = ${d.registry.network} and p.onchain_project_id is not null
    and p.hidden_at is null and p.owner_address is not null
    and exists (select 1 from contracts c where c.project_id = p.id)
    and not exists (
      select 1 from contracts c where c.project_id = p.id
        and c.creator_address is distinct from p.owner_address
        and c.onchain_owner is distinct from p.owner_address
        and not exists (select 1 from ownership_proofs op
                        where op.project_id = p.id and op.contract = c.address and op.owner = p.owner_address))
  order by p.id`;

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

/** Every contract of the project synced past `endBlock`? (No contracts: nothing to seal.) */
const projectComplete = async (sql: Sql, projectId: number, endBlock: number) => {
  const rows = await sql<{ status: string | null; last: string | null }[]>`
    select sp.status, c.last_synced_block::text as last
    from contracts c left join sync_progress sp on sp.contract = c.address
    where c.project_id = ${projectId}`;
  return rows.length > 0 && rows.every((r) => r.status === 'synced' && r.last !== null && Number(r.last) >= endBlock);
};

/** Days to seal, oldest first: the latest complete day, after any missed since the last Seal. Pure. */
export const daysToSeal = (lastSealedDay: number | null, latestDay: number): number[] => {
  // A project's first Seal is the latest day; there is nothing to catch up on.
  const first = lastSealedDay === null ? latestDay : Math.max(lastSealedDay + 1, latestDay - SEAL_CATCH_UP_DAYS + 1);
  return Array.from({ length: Math.max(0, latestDay - first + 1) }, (_, i) => first + i);
};

export const sealProjects = async (d: AttesterDeps, nowMs = Date.now()) => {
  const latest = sealableDay(nowMs);
  const latestStr = dayKey(latest);
  const projects = await attestedProjects(d);
  const endBlocks = new Map<number, number>();
  let sealed = 0;

  /** 'wait' = this day isn't settled yet, and the registry takes days in order, so later ones wait too. */
  const sealDay = async (p: ClaimedProject, day: number, finalize: () => Promise<void>): Promise<'sealed' | 'skipped' | 'wait'> => {
    const dayStr = dayKey(day);
    const [row] = await d.sql<{ tx_hash: string | null; sent_tx: string | null }[]>`
      select tx_hash, sent_tx from snapshots where project_id = ${p.id} and period_end = ${dayStr}`;
    // A Seal tx from an earlier pass that never confirmed (e.g. the receipt wait timed out):
    // never send a second one, and never rewrite the payload its hash was computed from.
    if (row?.sent_tx && !row.tx_hash) {
      const state = await sentTxState(d, row.sent_tx as Hex);
      if (state === 'success') {
        await d.sql`update snapshots set tx_hash = ${row.sent_tx} where project_id = ${p.id} and period_end = ${dayStr}`;
        return 'sealed';
      }
      if (state === 'pending') {
        d.log.info('seal waits: earlier tx still pending', { slug: p.slug, day: dayStr, tx: row.sent_tx });
        return 'wait';
      }
      // reverted or dropped: nothing is on-chain for this day, so it can be sealed afresh.
      d.log.warn('earlier seal tx did not land; sealing again', { slug: p.slug, day: dayStr, tx: row.sent_tx, state });
      await d.sql`update snapshots set sent_tx = null where project_id = ${p.id} and period_end = ${dayStr} and tx_hash is null`;
    }

    if (!endBlocks.has(day)) endBlocks.set(day, await lastBlockOfDay(d.api, day));
    if (!(await projectComplete(d.sql, p.id, endBlocks.get(day)!))) {
      d.log.info('seal waits: day not fully synced', { slug: p.slug, day: dayStr, end_block: endBlocks.get(day) });
      return 'wait';
    }
    await finalize();

    const daily = await dailyRow(d.sql, p.id, dayStr);
    if (daily.organic_dau > daily.raw_dau) {
      d.log.error('seal skipped: organic > raw (the registry would revert)', { slug: p.slug, day: dayStr });
      return 'skipped';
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
      { functionName: 'snapshot', args: [BigInt(p.onchain_id), periodEndFromDate(dayStr), hash, daily.organic_dau, daily.raw_dau, daily.tx_count] },
      { projectId: p.id, nowMs },
      async (sent) => {
        await d.sql`update snapshots set sent_tx = ${sent.toLowerCase()} where project_id = ${p.id} and period_end = ${dayStr}`;
      },
    );
    await d.sql`update snapshots set tx_hash = ${tx.toLowerCase()} where project_id = ${p.id} and period_end = ${dayStr}`;
    d.log.info('sealed', { slug: p.slug, day: dayStr, hash, tx, organic: daily.organic_dau, raw: daily.raw_dau, txs: daily.tx_count });
    return 'sealed';
  };

  for (const p of projects) {
    let day = latest;
    try {
      const [done] = await d.sql`
        select 1 from snapshots where project_id = ${p.id} and period_end = ${latestStr} and tx_hash is not null`;
      if (done) continue;
      const last = Number(
        await d.publicClient.readContract({
          address: d.registry.address,
          abi: verumRegistryAbi,
          functionName: 'lastPeriodEnd',
          args: [BigInt(p.onchain_id)],
        }),
      );
      // Make the project's daily rows final before hashing them; once per project is enough.
      let final = false;
      const finalize = async () => {
        if (!final) await rollupProject(d.rollup, p.id, nowMs);
        final = true;
      };
      for (day of daysToSeal(last === 0 ? null : last / (DAY_MS / 1000), latest)) {
        const limits = await loadLimits(d, nowMs);
        if (limits.broken) {
          d.log.error('attester stopped: Seals reverted on several projects; fix the cause and restart the worker');
          return { sealed, day: latestStr };
        }
        if (limits.left === 0) {
          d.log.error('attester daily budget used up: remaining Seals wait (ATTESTER_MAX_TXS_PER_DAY)', { max: d.maxTxsPerDay });
          return { sealed, day: latestStr };
        }
        if (limits.sealPaused(p.id)) break;
        const r = await sealDay(p, day, finalize);
        if (r === 'sealed') sealed++;
        if (r === 'wait') break;
      }
    } catch (err) {
      d.log.error('seal failed', { slug: p.slug, day: dayKey(day), error: err instanceof Error ? err.message.split('\n')[0] : String(err) });
    }
  }
  return { sealed, day: latestStr };
};

// ---------------------------------------------------------------- milestones

interface OpenMilestone {
  project_id: number;
  idx: number;
  metric: MilestoneMetric;
  target: string;
  window_days: number;
  registered_at: Date | null;
}

export const markMilestones = async (d: AttesterDeps, nowMs = Date.now()) => {
  let marked = 0;

  const markOne = async (p: ClaimedProject, m: OpenMilestone): Promise<void> => {
    if (!milestoneOpen(nowMs, m.window_days, milestoneClockStart(m.registered_at))) return;
    const col = MILESTONE_STAT_COLUMN[m.metric];
    if (!col) return;
    const [s] = await d.sql.unsafe(`select ${col}::text as v, score_provisional from project_stats where project_id = $1`, [m.project_id]);
    if (!s || s.v === null) return;
    // D7 isn't measured yet while the score is provisional: never mark it from a placeholder.
    if (m.metric === 'd7_retention' && s.score_provisional) return;
    const value = encodeMilestoneValue(m.metric, Number(s.v));
    if (value < encodeMilestoneTarget(m.metric, Number(m.target))) return;

    const limits = await loadLimits(d, nowMs);
    if (limits.markPaused(m.project_id, m.idx)) return;
    if (limits.left === 0 || limits.marksLeft === 0) {
      d.log.error('attester daily budget used up: remaining milestone marks wait (ATTESTER_MAX_TXS_PER_DAY)', { max: d.maxTxsPerDay });
      return;
    }
    const tx = await sendRegistryTx(
      d,
      { functionName: 'markMilestone', args: [BigInt(p.onchain_id), m.idx, value] },
      { projectId: m.project_id, idx: m.idx, nowMs },
    );
    await d.sql`
      update milestones set reached_at = now(), reached_tx = ${tx.toLowerCase()}
      where project_id = ${m.project_id} and idx = ${m.idx} and reached_at is null`;
    marked++;
    d.log.info('milestone marked', { slug: p.slug, idx: m.idx, metric: m.metric, value: value.toString(), tx });
  };

  for (const p of await attestedProjects(d)) {
    const open = await d.sql<OpenMilestone[]>`
      select m.project_id, m.idx, m.metric, m.target::text, m.window_days, p.registered_at
      from milestones m join projects p on p.id = m.project_id
      where m.project_id = ${p.id} and m.reached_at is null order by m.idx`;
    for (const m of open) {
      // Everything about one milestone stays in here: its values come from the project's owner, and
      // a bad one must not keep the next project's milestones from being marked.
      try {
        await markOne(p, m);
      } catch (err) {
        d.log.error('markMilestone failed', { slug: p.slug, idx: m.idx, error: err instanceof Error ? err.message.split('\n')[0] : String(err) });
      }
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
  await settleTxs(d);
  if ((await loadLimits(d, nowMs)).broken) {
    d.log.error('attester stopped: Seals reverted on several projects; fix the cause and restart the worker', { projects: BREAKER_PROJECTS });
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
