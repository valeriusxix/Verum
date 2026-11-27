/**
 * Seals (§6): `metricsHash = keccak256(canonical JSON of that day's daily_metrics row + cohort row)`.
 * One canonicalization shared by the attester (worker), the API (/snapshots/:date) and the browser
 * "recompute" button, so all three hash the same bytes.
 *
 * Canonical JSON here: object keys sorted by UTF-16 code unit order (as JS sort), no whitespace,
 * strings JSON-escaped, `undefined` keys dropped, numbers must be finite. Values that need exact
 * precision (wei, token amounts, USD) are kept as decimal STRINGS in payloads, so number formatting
 * never differs between languages.
 */
import { keccak256, stringToBytes, type Hex } from 'viem';

export type CanonicalValue = null | boolean | number | string | CanonicalValue[] | { [k: string]: CanonicalValue | undefined };

export const canonicalJson = (value: CanonicalValue): string => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`canonicalJson: non-finite number ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k] as CanonicalValue)}`).join(',')}}`;
};

export const metricsHash = (payload: CanonicalValue): Hex => keccak256(stringToBytes(canonicalJson(payload)));

// ---------------------------------------------------------------- Seal payload (Day 9, 27 Nov 2026)

/** One day's `daily_metrics` row, as sealed. Decimals stay strings (exact). */
export interface SealDaily {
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
}

/** That day's cohort row (wallets first seen that day). D1/D7/D30 are null until measured. */
export interface SealCohort {
  size: number;
  d1: number | null;
  d7: number | null;
  d30: number | null;
}

/**
 * The exact object a Seal hashes (§6). Version 1. `daily_metrics` with no activity that day is
 * all zeros rather than missing, so a quiet day is still sealed honestly.
 */
export const sealPayload = (p: {
  slug: string;
  onchainId: number;
  periodEnd: string;
  daily: SealDaily;
  cohort: SealCohort | null;
}) => ({
  v: 1,
  project: p.slug,
  project_id: p.onchainId,
  period_end: p.periodEnd,
  daily_metrics: { ...p.daily },
  cohort: p.cohort ? { ...p.cohort } : null,
});

export const EMPTY_SEAL_DAILY: SealDaily = {
  raw_dau: 0,
  organic_dau: 0,
  new_wallets: 0,
  returning_wallets: 0,
  tx_count: 0,
  success_rate: null,
  qie_volume: '0',
  qusdc_volume: '0',
  usd_volume: '0',
  qie_usd: null,
  price_source: null,
};
