/**
 * Display formatting. Addresses: stored lowercase, shown checksummed and truncated (§12).
 * Time: stored UTC, shown in the viewer's local time with UTC on hover (§12).
 */
import { LABELS, type MilestoneMetric } from '@verum/shared';
import { getAddress } from 'viem';

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export const DASH = '—';

export const MILESTONE_LABEL: Record<MilestoneMetric, string> = {
  organic_wau: `${LABELS.organic} WAU`,
  organic_mau: `${LABELS.organic} MAU`,
  cumulative_wallets: `${LABELS.organic} wallets, all-time`,
  tx_count_30d: 'Txs, 30 days',
  usd_volume_30d: 'USD volume, 30 days',
  d7_retention: 'D7 retention',
};

export const fmtInt = (n: number | null | undefined) => (n === null || n === undefined ? DASH : intFmt.format(n));

export const fmtCompact = (n: number | null | undefined) => {
  if (n === null || n === undefined) return DASH;
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  return intFmt.format(n);
};

/** Ratio in [0, 1] -> "41.2%". */
export const fmtPct = (r: number | null | undefined, digits = 1) =>
  r === null || r === undefined || !Number.isFinite(r) ? DASH : `${(r * 100).toFixed(digits)}%`;

/** Growth ratio -> "+12.3%" / "−15.0%" (true minus sign). */
export const fmtGrowth = (r: number | null | undefined) => {
  if (r === null || r === undefined || !Number.isFinite(r)) return DASH;
  const s = (Math.abs(r) * 100).toFixed(1);
  return r > 0 ? `+${s}%` : r < 0 ? `−${s}%` : '0.0%';
};

/** Decimal string (USD) -> "$16,022". Null means no price: never shown as $0. */
export const fmtUsd = (s: string | null | undefined, digits = 0) => {
  if (s === null || s === undefined) return DASH;
  const n = Number(s);
  if (!Number.isFinite(n)) return DASH;
  if (n > 0 && n < 1 && digits === 0) return `$${n.toFixed(2)}`;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

export const fmtDecimal = (s: string | number | null | undefined, digits = 2) => {
  if (s === null || s === undefined) return DASH;
  const n = Number(s);
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : DASH;
};

export const fmtScore = (n: number | null | undefined) => (n === null || n === undefined ? DASH : n.toFixed(0));

export const checksum = (address: string): string => {
  try {
    return getAddress(address);
  } catch {
    return address;
  }
};

/** 0x1234…abcd (checksummed). */
export const shortAddress = (address: string) => {
  const a = checksum(address);
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
};

export const shortHash = (hash: string, head = 8, tail = 6) =>
  hash.length > head + tail + 1 ? `${hash.slice(0, head)}…${hash.slice(-tail)}` : hash;

const localDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const localDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export const fmtLocal = (iso: string, withTime = true) => (withTime ? localDateTime : localDate).format(new Date(iso));

export const fmtUtc = (iso: string) => `${new Date(iso).toISOString().replace('T', ' ').slice(0, 16)} UTC`;

/** A UTC calendar day ("2026-11-20") stays a UTC day: shown as "Nov 20, 2026". */
const utcDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const utcDayShort = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const utcMonth = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
export const fmtDay = (day: string, style: 'long' | 'short' | 'month' = 'long') =>
  (style === 'long' ? utcDay : style === 'short' ? utcDayShort : utcMonth).format(new Date(`${day}T00:00:00Z`));

export const fmtAge = (seconds: number | null | undefined) => {
  if (seconds === null || seconds === undefined) return DASH;
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
  if (seconds < 48 * 3600) return `${(seconds / 3600).toFixed(1)} h`;
  return `${Math.round(seconds / 86400)} d`;
};

/** Seconds since an ISO timestamp. */
export const ageOf = (iso: string, now = Date.now()) => Math.max(0, (now - Date.parse(iso)) / 1000);

export const trackLabel = (t: number | null) => (t === null ? DASH : `Track ${t}`);
