/**
 * Fixed-window rate limit, in memory, per key (client IP). Enough for a single API instance: it stops
 * floods, it isn't an exact quota.
 */
import { isIPv6 } from 'node:net';

const MAX_KEYS = 50_000;

export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** True if the call is allowed (and counts it). */
  take(key: string): boolean {
    const t = this.now();
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= t) {
      this.hits.delete(key); // re-inserted at the end, so the map stays in window order
      for (const [k, v] of this.hits) {
        if (v.resetAt > t && this.hits.size < MAX_KEYS) break;
        this.hits.delete(k);
      }
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return true;
    }
    if (cur.count >= this.limit) return false;
    cur.count++;
    return true;
  }
}

/**
 * The key an address is limited under. One IPv6 customer usually has a whole /64 (or more), so
 * counting single addresses would limit nobody; IPv4 (also as ::ffff:a.b.c.d) is counted as is.
 */
export const rateKey = (ip: string): string => {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${full.slice(0, 4).map((h) => parseInt(h, 16).toString(16)).join(':')}::/64`;
};
