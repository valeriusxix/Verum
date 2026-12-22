/**
 * VerumRegistry events -> typed records (§6). Pure: no I/O, so it's unit-tested.
 */
import { MAX_MILESTONE_WINDOW_DAYS, decodeMilestoneMetric, decodeMilestoneTarget, verumRegistryAbi, type MilestoneMetric } from '@verum/shared';
import { decodeEventLog, type Hex, type Log } from 'viem';

export interface EventMeta {
  block: number;
  logIndex: number;
  txHash: string;
}

export interface DecodedMilestone {
  idx: number;
  metric: MilestoneMetric;
  /** Display units (D7 as a ratio), like `milestones.target`. */
  target: number;
  windowDays: number;
  /** unix seconds, 0 = not reached */
  reachedAt: number;
}

export type RegistryEvent = EventMeta &
  (
    | { kind: 'registered'; id: number; owner: string; slug: string; metadataURI: string }
    | { kind: 'contracts'; id: number; contracts: string[] }
    | { kind: 'metadata'; id: number; metadataURI: string }
    | { kind: 'milestones'; id: number; milestones: DecodedMilestone[]; unknownSlots: number[]; badWindowSlots: number[] }
    | { kind: 'reached'; id: number; idx: number; value: bigint; at: number }
    | { kind: 'snapshot'; id: number; periodEnd: number; metricsHash: string }
    | { kind: 'watched'; id: number; user: string; on: boolean }
    | { kind: 'owner'; id: number; previousOwner: string; newOwner: string }
  );

const lower = (a: string) => a.toLowerCase();

/** Decodes registry logs, skipping anything that isn't one of ours. Sorted by (block, logIndex). */
export const decodeRegistryLogs = (logs: readonly Log[]): RegistryEvent[] => {
  const out: RegistryEvent[] = [];
  for (const log of logs) {
    if (log.blockNumber === null || log.logIndex === null || log.transactionHash === null) continue; // pending
    let ev;
    try {
      ev = decodeEventLog({ abi: verumRegistryAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const meta: EventMeta = { block: Number(log.blockNumber), logIndex: log.logIndex, txHash: lower(log.transactionHash) };
    const a = ev.args as Record<string, unknown>;
    const id = Number(a.id as bigint);
    switch (ev.eventName) {
      case 'ProjectRegistered':
        out.push({ ...meta, kind: 'registered', id, owner: lower(a.owner as string), slug: a.slug as string, metadataURI: a.metadataURI as string });
        break;
      case 'ContractsAdded':
        out.push({ ...meta, kind: 'contracts', id, contracts: (a.contracts as string[]).map(lower) });
        break;
      case 'MetadataUpdated':
        out.push({ ...meta, kind: 'metadata', id, metadataURI: a.metadataURI as string });
        break;
      case 'MilestonesSet': {
        const raw = a.milestones as readonly { metric: Hex; target: bigint; windowDays: number; reachedAt: bigint }[];
        const milestones: DecodedMilestone[] = [];
        const unknownSlots: number[] = [];
        const badWindowSlots: number[] = [];
        raw.forEach((m, idx) => {
          if (BigInt(m.metric) === 0n) return; // unset slot
          const metric = decodeMilestoneMetric(m.metric);
          if (!metric) {
            unknownSlots.push(idx);
            return;
          }
          // The registry takes any uint32 above 0. Outside our range the slot counts as unset.
          if (m.windowDays < 1 || m.windowDays > MAX_MILESTONE_WINDOW_DAYS) {
            badWindowSlots.push(idx);
            return;
          }
          milestones.push({ idx, metric, target: decodeMilestoneTarget(metric, m.target), windowDays: Number(m.windowDays), reachedAt: Number(m.reachedAt) });
        });
        out.push({ ...meta, kind: 'milestones', id, milestones, unknownSlots, badWindowSlots });
        break;
      }
      case 'MilestoneReached':
        out.push({ ...meta, kind: 'reached', id, idx: Number(a.idx), value: a.value as bigint, at: Number(a.at as bigint) });
        break;
      case 'Snapshot':
        out.push({ ...meta, kind: 'snapshot', id, periodEnd: Number(a.periodEnd as bigint), metricsHash: lower(a.metricsHash as string) });
        break;
      case 'Watched':
        out.push({ ...meta, kind: 'watched', id, user: lower(a.user as string), on: a.on as boolean });
        break;
      case 'OwnershipTransferred':
        out.push({ ...meta, kind: 'owner', id, previousOwner: lower(a.previousOwner as string), newOwner: lower(a.newOwner as string) });
        break;
    }
  }
  return out.sort((x, y) => x.block - y.block || x.logIndex - y.logIndex);
};
