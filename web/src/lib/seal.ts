/**
 * "Recompute" for a Seal (§7.6.8): fetch the payload, hash it in the browser and compare it with
 * (1) the hash Verum stored and (2) the `Snapshot` event on-chain. Loaded lazily, on click.
 *
 * The browser hashes with the same `canonicalJson` the attester uses (packages/shared/snapshot.ts),
 * so a match means the numbers on the page are exactly the ones written to the chain.
 */
import {
  NETWORKS,
  canonicalJson,
  metricsHash,
  periodEndFromDate,
  verumRegistryAbi,
  type CanonicalValue,
} from '@verum/shared';
import { decodeEventLog, keccak256, stringToBytes, type Hex } from 'viem';
import { api } from './api';
import type { RegistryInfo } from './env';

export type OnchainCheck =
  | { status: 'match'; metricsHash: Hex }
  | { status: 'mismatch'; metricsHash: Hex; reason: string }
  | { status: 'no_tx' }
  | { status: 'error'; reason: string };

export interface RecomputeResult {
  computed: Hex;
  stored: string;
  /** keccak(payload canonicalised here) === stored hash */
  hashMatches: boolean;
  /** the API's `canonical` string is exactly what we canonicalised */
  canonicalMatches: boolean;
  onchain: OnchainCheck;
}

const rpc = async (url: string, method: string, params: unknown[]) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message ?? 'RPC error');
  return body.result;
};

interface RpcLog {
  address: string;
  topics: Hex[];
  data: Hex;
}

const checkOnchain = async (
  txHash: string,
  date: string,
  computed: Hex,
  registry: RegistryInfo,
): Promise<OnchainCheck> => {
  const urls = NETWORKS[registry.network].rpcUrls;
  let receipt: { logs: RpcLog[] } | null = null;
  let lastErr = 'no RPC answered';
  for (const url of urls) {
    try {
      receipt = (await rpc(url, 'eth_getTransactionReceipt', [txHash])) as { logs: RpcLog[] } | null;
      break;
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }
  if (receipt === null) return { status: 'error', reason: `Couldn’t read the Seal tx: ${lastErr}` };
  const wantPeriod = periodEndFromDate(date);
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== registry.address.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: verumRegistryAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (ev.eventName !== 'Snapshot') continue;
      const args = ev.args as { periodEnd: bigint; metricsHash: Hex };
      if (args.periodEnd !== wantPeriod) {
        return { status: 'mismatch', metricsHash: args.metricsHash, reason: `on-chain periodEnd is ${args.periodEnd}, expected ${wantPeriod}` };
      }
      return args.metricsHash.toLowerCase() === computed.toLowerCase()
        ? { status: 'match', metricsHash: args.metricsHash }
        : { status: 'mismatch', metricsHash: args.metricsHash, reason: 'on-chain metricsHash differs from the payload hash' };
    } catch {
      /* not one of ours */
    }
  }
  return { status: 'error', reason: 'No Snapshot event from the Verum registry in that tx' };
};

export const recomputeSeal = async (slug: string, date: string, registry: RegistryInfo | null): Promise<RecomputeResult> => {
  const { data } = await api.snapshot(slug, date);
  const payload = data.payload as CanonicalValue;
  const canonical = canonicalJson(payload);
  const computed = metricsHash(payload);
  const fromApiString = keccak256(stringToBytes(data.canonical));
  const hashMatches = computed.toLowerCase() === data.metrics_hash.toLowerCase();
  const canonicalMatches = canonical === data.canonical && fromApiString === computed;
  const onchain: OnchainCheck = !data.tx_hash
    ? { status: 'no_tx' }
    : !registry
      ? { status: 'error', reason: 'No registry configured' }
      : await checkOnchain(data.tx_hash, date, computed, registry);
  return { computed, stored: data.metrics_hash, hashMatches, canonicalMatches, onchain };
};
