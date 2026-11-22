/**
 * Fixed-window rate limit for the one write route (POST /v1/ownership-proofs). In memory, per key
 * (client IP). Enough for a single API instance; a signature check is cheap, this only stops floods.
 */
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
      if (this.hits.size > 10_000) {
        for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
      }
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return true;
    }
    if (cur.count >= this.limit) return false;
    cur.count++;
    return true;
  }
}
