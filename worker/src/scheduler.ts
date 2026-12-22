/**
 * Sync scheduler (§3, §5.1): every 2 min, sync every tracked contract.
 *  - never-synced contracts are backfills: priority `high` (new registrations jump the queue),
 *    at most MAX_CONCURRENT_BACKFILLS at once, running in the background across ticks.
 *  - synced contracts get an incremental sync: every tick while active, less often once quiet
 *    (`syncIntervalMs`), because all contracts share ~3 explorer requests a second.
 *  - a contract is never synced twice at the same time.
 */
import { MAX_CONCURRENT_BACKFILLS } from '@verum/shared';
import { syncContract, type SyncDeps } from './ingest/sync';

/** A backfill that failed waits this long before it is tried again (16 Dec review). */
export const BACKFILL_RETRY_MS = 15 * 60_000;

const HOUR_MS = 3_600_000;

/**
 * How long a synced contract may wait for its next sync, by its last tx. Pure. Rollups run every
 * 10 min, so up to that a slower sync doesn't change what a page shows.
 */
export const syncIntervalMs = (lastTxMs: number | null, nowMs: number): number => {
  const quietMs = lastTxMs === null ? Infinity : nowMs - lastTxMs;
  if (quietMs < 24 * HOUR_MS) return 0; // every tick
  return quietMs < 7 * 24 * HOUR_MS ? 10 * 60_000 : 30 * 60_000;
};

export interface BackfillCandidate {
  address: string;
  status: string | null;
  updated_at: Date | null;
}

/**
 * Never-synced contracts in the order to start them. Pure. A contract whose last attempt failed
 * waits BACKFILL_RETRY_MS, then goes behind every contract that hasn't failed, least recently tried
 * first, so a few contracts that keep failing can't hold the only backfill slots forever.
 */
export const backfillOrder = (rows: readonly BackfillCandidate[], nowMs: number): string[] =>
  rows
    .filter((r) => r.status !== 'error' || r.updated_at === null || nowMs - r.updated_at.getTime() >= BACKFILL_RETRY_MS)
    .map((r, i) => ({ r, i, failed: r.status === 'error' ? 1 : 0, at: r.updated_at?.getTime() ?? 0 }))
    .sort((a, b) => a.failed - b.failed || (a.failed ? a.at - b.at : a.i - b.i))
    .map((x) => x.r.address);

export class Scheduler {
  private readonly inFlight = new Set<string>();
  private backfills = 0;
  private ticking = false;

  constructor(private readonly d: SyncDeps) {}

  /** One pass. Resolves when the incremental syncs are done; backfills keep running. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const head = await this.d.api.indexedHead({ priority: 'high' });
      const contracts = await this.d.sql<
        { address: string; last_synced_block: string | null; status: string | null; updated_at: Date | null; last_tx: Date | null }[]
      >`
        select c.address, c.last_synced_block, sp.status, sp.updated_at,
          (select max(t.ts) from txs t where t.contract = c.address) as last_tx
        from contracts c left join sync_progress sp on sp.contract = c.address
        left join projects p on p.id = c.project_id
        where p.hidden_at is null
        order by c.last_synced_block nulls first, c.address`;

      const waiting = contracts.filter((c) => c.last_synced_block === null && !this.inFlight.has(c.address));
      for (const address of backfillOrder(waiting, Date.now())) {
        if (this.backfills >= MAX_CONCURRENT_BACKFILLS) break;
        this.backfills++;
        void this.run(address, head, 'high').finally(() => this.backfills--);
      }

      for (const c of contracts) {
        if (c.last_synced_block === null || this.inFlight.has(c.address)) continue;
        const due = (c.updated_at?.getTime() ?? 0) + syncIntervalMs(c.last_tx?.getTime() ?? null, Date.now());
        if (Date.now() < due) continue;
        await this.run(c.address, head, 'normal');
      }
    } catch (err) {
      this.d.log.error('tick failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.ticking = false;
    }
  }

  /** Waits for all running syncs (used by `--once` and shutdown). */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) await new Promise((r) => setTimeout(r, 250));
  }

  private async run(address: string, head: number, priority: 'high' | 'normal'): Promise<void> {
    this.inFlight.add(address);
    try {
      await syncContract(this.d, address, head, priority);
    } catch (err) {
      this.d.log.error('sync failed', { address, error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.inFlight.delete(address);
    }
  }
}
