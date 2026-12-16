/**
 * Peek mode (§5.1.5, §7.6): an unregistered address, read straight from the explorer in the browser
 * (CORS is open, §4.2). Last 10,000 txs only, raw metrics only: no organic filter, no history, no proof.
 * Pages of 1,000 (newest first) so the first numbers appear within seconds (§7.1: < 10 s).
 */
import { PEEK_TX_LIMIT, explorerAddressCountersSchema, explorerAddressSchema, explorerTxlistResponseSchema, type DailyMetricDto, type ExplorerTxlistRow } from '@verum/shared';
import { useEffect, useState } from 'react';
import { EXPLORER_API_V1, EXPLORER_API_V2 } from './env';

const PAGE = 1_000;
const PAGES = PEEK_TX_LIMIT / PAGE;
/** ≤ 3 req/s to the explorer, like the worker (§4.2). */
const MIN_GAP_MS = 340;

export interface PeekRow {
  hash: string;
  ts: number;
  from: string;
  ok: boolean;
  selector: string;
  valueWei: bigint;
}

export interface PeekInfo {
  /** null when the explorer lookup failed: unknown, not "wallet". */
  isContract: boolean | null;
  /** The explorer has never seen this address (404): no code, no txs. */
  unknown: boolean;
  isVerified: boolean | null;
  creator: string | null;
  name: string | null;
  totalTxs: number | null;
}

export interface PeekState {
  info: PeekInfo | null;
  rows: PeekRow[];
  pagesLoaded: number;
  done: boolean;
  /** Hit the 10k cap: older txs exist but aren't read. */
  capped: boolean;
  error: string | null;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

const getJson = async (url: string, signal: AbortSignal, tries = 3): Promise<unknown> => {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { signal });
      if (res.status === 429 || res.status >= 500) throw new Error(`explorer ${res.status}`);
      if (!res.ok) throw Object.assign(new Error(`explorer ${res.status}`), { fatal: true, status: res.status });
      return await res.json();
    } catch (e) {
      if (signal.aborted || (e as { fatal?: boolean }).fatal || i >= tries - 1) throw e;
      await sleep(500 * 2 ** i + Math.random() * 300, signal);
    }
  }
};

const toRow = (r: ExplorerTxlistRow): PeekRow => ({
  hash: r.hash,
  ts: Number(r.timeStamp),
  from: r.from.toLowerCase(),
  ok: r.isError === '0',
  selector: r.input.length >= 10 ? r.input.slice(0, 10).toLowerCase() : '0x',
  valueWei: BigInt(r.value),
});

export const usePeek = (address: string): PeekState => {
  const [state, setState] = useState<PeekState>({ info: null, rows: [], pagesLoaded: 0, done: false, capped: false, error: null });

  useEffect(() => {
    const ac = new AbortController();
    const { signal } = ac;
    setState({ info: null, rows: [], pagesLoaded: 0, done: false, capped: false, error: null });

    (async () => {
      let unknown = false;
      const [addr, counters] = await Promise.all([
        getJson(`${EXPLORER_API_V2}/addresses/${address}`, signal)
          .then((j) => explorerAddressSchema.safeParse(j))
          .catch((e: unknown) => {
            if (signal.aborted) throw e;
            // 404 = an address the explorer has never seen: a valid answer ("no calls"), not an error.
            if ((e as { status?: number }).status === 404) unknown = true;
            return null;
          }),
        getJson(`${EXPLORER_API_V2}/addresses/${address}/counters`, signal)
          .then((j) => explorerAddressCountersSchema.safeParse(j))
          .catch(() => null),
      ]);
      const ok = addr?.success ? addr.data : null;
      const info: PeekInfo = {
        isContract: ok ? ok.is_contract : unknown ? false : null,
        unknown,
        isVerified: ok ? ok.is_verified : null,
        creator: ok ? ok.creator_address_hash : null,
        name: ok ? ok.name : null,
        totalTxs: counters?.success ? Number(counters.data.transactions_count) : unknown ? 0 : null,
      };
      setState((s) => ({ ...s, info }));
      if (unknown) {
        setState((s) => ({ ...s, pagesLoaded: 1, done: true }));
        return;
      }

      let rows: PeekRow[] = [];
      for (let page = 1; page <= PAGES; page++) {
        const t0 = Date.now();
        const url = `${EXPLORER_API_V1}?module=account&action=txlist&address=${address}&sort=desc&page=${page}&offset=${PAGE}`;
        const parsed = explorerTxlistResponseSchema.safeParse(await getJson(url, signal));
        if (!parsed.success) throw new Error('Unexpected explorer response');
        const got = parsed.data.result ?? [];
        // Calls *into* the address (a contract's users), not txs it sent.
        const into = got.filter((r) => r.to.toLowerCase() === address).map(toRow);
        rows = rows.concat(into);
        const last = got.length < PAGE;
        const capped = !last && page === PAGES;
        setState((s) => ({ ...s, rows, pagesLoaded: page, done: last || page === PAGES, capped }));
        if (last) break;
        await sleep(Math.max(0, MIN_GAP_MS - (Date.now() - t0)), signal);
      }
    })().catch((e: unknown) => {
      if (signal.aborted) return;
      setState((s) => ({ ...s, done: true, error: e instanceof Error ? e.message : 'Explorer request failed' }));
    });

    return () => ac.abort();
  }, [address]);

  return state;
};

// ---------------------------------------------------------------- raw metrics over the loaded window

export interface PeekMetrics {
  txs: number;
  wallets: number;
  successRate: number | null;
  dau: number;
  wau: number;
  mau: number;
  /** Oldest loaded tx (unix s): windows reaching past it are lower bounds when capped. */
  oldest: number | null;
  newest: number | null;
  qieVolume: number;
  top10Share: number | null;
  topMethods: { method: string; count: number }[];
  daily: DailyMetricDto[];
}

const DAY = 86_400;

export const peekMetrics = (rows: PeekRow[], now = Date.now() / 1000): PeekMetrics => {
  const wallets = new Set<string>();
  const byWallet = new Map<string, number>();
  const methods = new Map<string, number>();
  const win = { d: new Set<string>(), w: new Set<string>(), m: new Set<string>() };
  const days = new Map<string, { wallets: Set<string>; txs: number; ok: number }>();
  let ok = 0;
  let volWei = 0n;
  for (const r of rows) {
    wallets.add(r.from);
    byWallet.set(r.from, (byWallet.get(r.from) ?? 0) + 1);
    methods.set(r.selector, (methods.get(r.selector) ?? 0) + 1);
    if (r.ok) {
      ok++;
      volWei += r.valueWei;
    }
    const age = now - r.ts;
    if (age < DAY) win.d.add(r.from);
    if (age < 7 * DAY) win.w.add(r.from);
    if (age < 30 * DAY) win.m.add(r.from);
    const day = new Date(r.ts * 1000).toISOString().slice(0, 10);
    const d = days.get(day) ?? { wallets: new Set<string>(), txs: 0, ok: 0 };
    d.wallets.add(r.from);
    d.txs++;
    if (r.ok) d.ok++;
    days.set(day, d);
  }
  const counts = [...byWallet.values()].sort((a, b) => b - a);
  const top10 = counts.slice(0, 10).reduce((t, n) => t + n, 0);
  const ts = rows.map((r) => r.ts);

  // Dense daily series from the oldest loaded day to the newest (days without calls are real zeros here).
  const daily: DailyMetricDto[] = [];
  if (ts.length) {
    const first = Math.floor(Math.min(...ts) / DAY) * DAY;
    const last = Math.floor(Math.max(...ts) / DAY) * DAY;
    for (let t = first; t <= last; t += DAY) {
      const day = new Date(t * 1000).toISOString().slice(0, 10);
      const d = days.get(day);
      const n = d?.wallets.size ?? 0;
      daily.push({
        day,
        raw_dau: n,
        organic_dau: n,
        new_wallets: 0,
        returning_wallets: 0,
        tx_count: d?.txs ?? 0,
        success_rate: d && d.txs ? d.ok / d.txs : null,
        qie_volume: '0',
        usd_volume: null,
        qusdc_volume: '0',
        qie_usd: null,
        price_source: null,
        price_day: null,
      });
    }
  }

  return {
    txs: rows.length,
    wallets: wallets.size,
    successRate: rows.length ? ok / rows.length : null,
    dau: win.d.size,
    wau: win.w.size,
    mau: win.m.size,
    oldest: ts.length ? Math.min(...ts) : null,
    newest: ts.length ? Math.max(...ts) : null,
    qieVolume: Number(volWei / 10n ** 14n) / 1e4,
    top10Share: rows.length ? top10 / rows.length : null,
    topMethods: [...methods.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([method, count]) => ({ method, count })),
    daily,
  };
};
