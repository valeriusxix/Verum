/**
 * Organic-signal filter (§5.3). Pure. Every flag carries a human-readable reason (shown on hover).
 */
import { ORGANIC_FILTER, isKnownSystemAddress, type SignerVia, type WalletFlag } from '@verum/shared';
import type { ProjectTx } from './model';

export interface FlagInput {
  txs: readonly ProjectTx[];
  /** Contract creators (from the explorer), lowercase. */
  creators: ReadonlyMap<string, string>; // wallet -> contract it created
  owner: string | null;
  teamWallets: readonly string[];
  /** Chain-wide sent-tx count (eth_getTransactionCount) for chainCountCandidates. */
  chainTxCount: ReadonlyMap<string, number>;
}

export type WalletFlags = Map<string, Map<WalletFlag, string>>;

const add = (out: WalletFlags, wallet: string, flag: WalletFlag, reason: string) => {
  let m = out.get(wallet);
  if (!m) out.set(wallet, (m = new Map()));
  if (!m.has(flag)) m.set(flag, reason);
};

const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** Per-wallet distinct-tx timestamps, ascending. */
export const walletTimes = (txs: readonly ProjectTx[]): Map<string, number[]> => {
  const m = new Map<string, number[]>();
  for (const t of txs) for (const w of t.wallets) (m.get(w) ?? m.set(w, []).get(w)!).push(t.ts);
  for (const v of m.values()) v.sort((a, b) => a - b);
  return m;
};

/** Largest number of timestamps inside any half-open window [t, t + windowMs). */
export const maxInWindow = (times: readonly number[], windowMs: number): { count: number; start: number } => {
  let best = { count: 0, start: times[0] ?? 0 };
  for (let i = 0, j = 0; i < times.length; i++) {
    while (j < times.length && times[j]! - times[i]! < windowMs) j++;
    if (j - i > best.count) best = { count: j - i, start: times[i]! };
  }
  return best;
};

/** Coefficient of variation of consecutive intervals (population std / mean). 0 if all intervals are 0. */
export const intervalCv = (times: readonly number[]): number => {
  const iv = times.slice(1).map((t, i) => t - times[i]!);
  const mean = iv.reduce((s, x) => s + x, 0) / iv.length;
  if (mean === 0) return 0;
  const variance = iv.reduce((s, x) => s + (x - mean) ** 2, 0) / iv.length;
  return Math.sqrt(variance) / mean;
};

/** Wallets whose first action in this project was gas-free: how they acted, and when. */
export const gasFreeStarts = (txs: readonly ProjectTx[]): Map<string, { via: SignerVia; ts: number }> => {
  const out = new Map<string, { via: SignerVia; ts: number }>();
  const seen = new Set<string>();
  for (const t of txs) {
    for (const w of t.wallets) {
      if (seen.has(w)) continue;
      seen.add(w);
      const via = t.gasFree?.get(w);
      if (via) out.set(w, { via, ts: t.ts });
    }
  }
  return out;
};

/** Wallets whose chain-wide sent-tx count the flags need. A smart account can't send a tx, so it needs none. */
export const chainCountCandidates = (txs: readonly ProjectTx[]): string[] => [
  ...new Set([...freshSingleCandidates(txs), ...[...gasFreeStarts(txs)].filter(([, s]) => s.via !== 'smart_account').map(([w]) => w)]),
];

/** Wallets that could be fresh_single: exactly one tx with the project, and it was their nonce-0 tx. */
export const freshSingleCandidates = (txs: readonly ProjectTx[]): string[] => {
  const times = walletTimes(txs);
  return txs
    .filter((t) => t.nonce === 0 && times.get(t.primary)?.length === 1)
    .map((t) => t.primary);
};

export const computeFlags = (input: FlagInput): WalletFlags => {
  const out: WalletFlags = new Map();
  const times = walletTimes(input.txs);
  const { bot, burst } = ORGANIC_FILTER;

  // team: creator, owner, self-declared team wallets
  for (const [w, contract] of input.creators) add(out, w, 'team', `created contract ${contract}`);
  if (input.owner) add(out, input.owner, 'team', 'project owner');
  for (const w of input.teamWallets) add(out, w, 'team', 'listed as team by the project owner');
  // team: the wallet the app pays its users' gas from. Not if it ever acted gas-free itself: that is
  // a person who also delivered someone else's action.
  const relayed = new Map<string, number>();
  for (const t of input.txs) if (t.relayer) relayed.set(t.relayer, (relayed.get(t.relayer) ?? 0) + 1);
  for (const t of input.txs) for (const w of t.gasFree?.keys() ?? []) relayed.delete(w);
  for (const [w, n] of relayed) add(out, w, 'team', `pays the gas for this app's users: sent ${n} tx${n === 1 ? '' : 's'} signed by others`);

  // bot
  for (const [w, t] of times) {
    if (isKnownSystemAddress(w)) add(out, w, 'bot', 'known QIE system / oracle address');
    const peak = maxInWindow(t, bot.rollingWindowHours * 3_600_000);
    if (peak.count >= bot.minTxsIn24h) add(out, w, 'bot', `${peak.count} txs within 24 h from ${utc(peak.start)}`);
    const week = maxInWindow(t, bot.sustainedWindowDays * 86_400_000);
    if (week.count >= bot.minTxsIn7d) add(out, w, 'bot', `${week.count} txs within 7 days from ${utc(week.start)}`);
    if (t.length >= bot.minTxsForCv) {
      const cv = intervalCv(t);
      if (cv < bot.maxIntervalCv) add(out, w, 'bot', `clockwork timing: interval CV ${cv.toFixed(3)} over ${t.length} txs`);
    }
  }

  // Accounts that began gas-free and never sent a tx of their own: this project is all they have done.
  const starts = gasFreeStarts(input.txs);
  const newGasFree = [...starts].filter(([w, s]) => s.via === 'smart_account' || input.chainTxCount.get(w) === 0);

  // burst: first-ever chain activity bunched in a 10-minute window. A gas-free account costs nothing
  // to make, so a smaller group of those is enough.
  const flagBunches = (list: { w: string; ts: number }[], min: number, reason: (n: number, from: string) => string) => {
    const firsts = [...list].sort((a, b) => a.ts - b.ts);
    const windowMs = burst.windowMinutes * 60_000;
    for (let i = 0, j = 0; i < firsts.length; i++) {
      while (j < firsts.length && firsts[j]!.ts - firsts[i]!.ts < windowMs) j++;
      if (j - i >= min) for (let k = i; k < j; k++) add(out, firsts[k]!.w, 'burst', reason(j - i, utc(firsts[i]!.ts)));
    }
  };
  const free = newGasFree.map(([w, s]) => ({ w, ts: s.ts }));
  const sent = input.txs.filter((t) => t.nonce === 0).map((t) => ({ w: t.primary, ts: t.ts }));
  flagBunches([...sent, ...free], burst.minWallets, (n, from) => `one of ${n} wallets whose first-ever chain tx came within 10 min of ${from}`);
  flagBunches(free, burst.minGasFree, (n, from) => `one of ${n} new gas-free accounts whose first action came within 10 min of ${from}`);

  // fresh_single: the wallet's only chain activity ever is one tx to this project
  for (const w of freshSingleCandidates(input.txs)) {
    if (input.chainTxCount.get(w) === 1) add(out, w, 'fresh_single', 'only chain activity ever is one tx to this project');
  }
  for (const [w] of newGasFree) {
    if (times.get(w)?.length === 1) add(out, w, 'fresh_single', 'only activity ever is one gas-free action in this project');
  }
  return out;
};
