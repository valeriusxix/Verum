/**
 * Recorded particles' source (§7.4): `/api/v2/main-page/transactions` on the mainnet explorer,
 * polled every 10 s (CORS open). Each tx not seen before spawns one particle, spread across the
 * interval so they rain rather than burst. A tx is noise when it involves a known system address
 * (§4.5) or comes from a wallet flagged `bot` in any project (GET /v1/chain/activity).
 * Polls are skipped while the scene is paused (tab hidden or canvas offscreen).
 */
import { EXPLORER_API_V2 } from '../lib/env';

const POLL_MS = 10_000;
const FIRST_BATCH = 30;

interface FeedTx {
  hash: string;
  from: string;
  to: string | null;
}

const parse = (j: unknown): FeedTx[] => {
  if (!Array.isArray(j)) return [];
  const out: FeedTx[] = [];
  for (const x of j as { hash?: unknown; from?: { hash?: unknown } | null; to?: { hash?: unknown } | null }[]) {
    if (typeof x?.hash !== 'string' || typeof x.from?.hash !== 'string') continue;
    out.push({ hash: x.hash, from: x.from.hash.toLowerCase(), to: typeof x.to?.hash === 'string' ? x.to.hash.toLowerCase() : null });
  }
  return out;
};

export interface FeedOptions {
  noise: ReadonlySet<string>;
  bots: ReadonlySet<string>;
  onTx: (noise: boolean) => void;
  active: () => boolean;
  signal: AbortSignal;
}

export const startFeed = (o: FeedOptions) => {
  const seen = new Set<string>();
  const timers = new Set<number>();
  let first = true;

  const poll = async () => {
    if (o.signal.aborted || !o.active()) return;
    try {
      const res = await fetch(`${EXPLORER_API_V2}/main-page/transactions`, { signal: o.signal });
      if (!res.ok) return;
      const txs = parse(await res.json()).filter((t) => !seen.has(t.hash));
      txs.forEach((t) => seen.add(t.hash));
      // Forget the OLDEST hashes only (a Set iterates in insertion order). Clearing everything made
      // the txs still on the explorer's front page rain down a second time.
      if (seen.size > 5_000) {
        for (const h of seen) {
          if (seen.size <= 2_500) break;
          seen.delete(h);
        }
      }
      const batch = first ? txs.slice(0, FIRST_BATCH) : txs;
      first = false;
      batch.reverse().forEach((t, i) => {
        const noise = o.noise.has(t.from) || (t.to !== null && o.noise.has(t.to)) || o.bots.has(t.from);
        const id = window.setTimeout(() => {
          timers.delete(id);
          if (!o.signal.aborted) o.onTx(noise);
        }, (i / Math.max(1, batch.length)) * (POLL_MS - 500));
        timers.add(id);
      });
    } catch {
      /* explorer hiccup: try again next interval */
    }
  };

  void poll();
  const iv = window.setInterval(() => void poll(), POLL_MS);
  o.signal.addEventListener('abort', () => {
    window.clearInterval(iv);
    timers.forEach((t) => window.clearTimeout(t));
  });
};
