/**
 * Chain activity, last 90 complete UTC days (§7.4; owner decision 22 Nov 2026):
 *  - total_txs: the explorer's daily tx chart (`/api/v2/stats/charts/transactions`);
 *  - system_txs: txs involving a known system address (§4.5, the oracle bot) that day, counted from
 *    the explorer `txlist`, the same source as the chain pulse.
 * Each run fetches the chart (one request). System counts are fetched only for days that are
 * missing, or that were counted less than 3 h after they ended (the explorer may still be indexing).
 * First run: ~50k txs in ~30 one-day block windows (≤ 3 req/s through the shared explorer client).
 */
import { KNOWN_SYSTEM_ADDRESSES, explorerTxChartSchema } from '@verum/shared';
import { z } from 'zod';
import type { Sql } from './db';
import type { ExplorerApi } from './explorer/api';
import type { Logger } from './log';
import { DAY_MS, dayIndex, dayKey } from './metrics/model';

export const ACTIVITY_DAYS = 90;
const SETTLE_MS = 3 * 3_600_000;
/** ~1 day of QIE blocks (3.6 s). */
const WINDOW_BLOCKS = 24_000;

const blockByTimeSchema = z.object({
  status: z.literal('1'),
  result: z.object({ blockNumber: z.string().regex(/^\d+$/) }),
});

export interface ActivityDeps {
  sql: Sql;
  api: ExplorerApi;
  log: Logger;
}

/** Days (indexes) whose system count must be (re)fetched. Pure, for tests. */
export const daysToCount = (
  wanted: readonly number[],
  stored: ReadonlyMap<number, number /* updated_at ms */>,
): number[] => wanted.filter((d) => {
  const at = stored.get(d);
  return at === undefined || at < (d + 1) * DAY_MS + SETTLE_MS;
});

/** Buckets txlist rows into UTC days, counting each hash once per day. */
export const bucketByDay = (rows: readonly { hash: string; timeStamp: string }[], days: ReadonlySet<number>) => {
  const seen = new Map<number, Set<string>>();
  for (const r of rows) {
    const d = dayIndex(Number(r.timeStamp) * 1000);
    if (!days.has(d)) continue;
    let s = seen.get(d);
    if (!s) seen.set(d, (s = new Set()));
    s.add(r.hash.toLowerCase());
  }
  return new Map([...days].map((d) => [d, seen.get(d)?.size ?? 0]));
};

const blockAt = async (api: ExplorerApi, unixS: number, closest: 'before' | 'after') =>
  Number(
    (await api.client.v1({ module: 'block', action: 'getblocknobytime', timestamp: unixS, closest }, blockByTimeSchema)).result.blockNumber,
  );

export const syncChainActivity = async (d: ActivityDeps, nowMs = Date.now()) => {
  const today = dayIndex(nowMs);
  const chart = await d.api.client.v2('stats/charts/transactions', explorerTxChartSchema);
  const totals = new Map<number, number>();
  for (const p of chart.chart_data) {
    const day = dayIndex(Date.parse(`${p.date}T00:00:00Z`));
    if (day < today && day >= today - ACTIVITY_DAYS) totals.set(day, p.transaction_count);
  }
  const wanted = [...totals.keys()].sort((a, b) => a - b);
  if (!wanted.length) return { days: 0, counted: 0 };

  const rows = await d.sql<{ day: string; updated_at: Date }[]>`
    select day::text, updated_at from chain_daily where day >= ${dayKey(wanted[0]!)}`;
  const stored = new Map(rows.map((r) => [dayIndex(Date.parse(`${r.day}T00:00:00Z`)), r.updated_at.getTime()]));
  const toCount = daysToCount(wanted, stored);

  let system = new Map<number, number>();
  if (toCount.length) {
    const from = toCount[0]!;
    const to = toCount.at(-1)!;
    const startblock = await blockAt(d.api, (from * DAY_MS) / 1000, 'after');
    const endblock = await blockAt(d.api, ((to + 1) * DAY_MS) / 1000 - 1, 'before');
    const all: { hash: string; timeStamp: string }[] = [];
    // ~1-day block windows: one txlist over 90 days times out at the explorer (22 Nov).
    for (const addr of KNOWN_SYSTEM_ADDRESSES) {
      for (let ws = startblock; ws <= endblock; ws += WINDOW_BLOCKS) {
        const we = Math.min(endblock, ws + WINDOW_BLOCKS - 1);
        let sb = ws;
        for (;;) {
          const page = await d.api.txlist(addr, { startblock: sb, endblock: we });
          all.push(...page);
          if (page.length < 10_000) break;
          sb = Number(page.at(-1)!.blockNumber); // overlap one block; hashes are de-duplicated per day
        }
      }
    }
    system = bucketByDay(all, new Set(toCount));
  }

  for (const day of wanted) {
    const counted = system.get(day);
    if (counted === undefined) {
      await d.sql`update chain_daily set total_txs = ${totals.get(day)!} where day = ${dayKey(day)}`;
    } else {
      await d.sql`
        insert into chain_daily (day, total_txs, system_txs) values (${dayKey(day)}, ${totals.get(day)!}, ${counted})
        on conflict (day) do update set total_txs = excluded.total_txs, system_txs = excluded.system_txs, updated_at = now()`;
    }
  }
  await d.sql`delete from chain_daily where day < ${dayKey(today - ACTIVITY_DAYS)}`;
  if (toCount.length) d.log.info('chain activity', { days: wanted.length, counted: toCount.length });
  return { days: wanted.length, counted: toCount.length };
};
