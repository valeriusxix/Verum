/**
 * Tiny in-memory response cache (§8: "cached 60 s"; badge 10 min). Protects Postgres from bursts
 * (a README badge on a busy repo, a judge refreshing). Keyed by `cacheKey`; only 200s are cached.
 * Bounded by entries and by total size, so large responses can't use up the process's memory.
 */
export interface CachedResponse {
  status: number;
  body: string;
  contentType: string;
  expires: number;
}

const DEFAULT_MAX_CHARS = 32 * 1024 * 1024;

export class TtlCache {
  private readonly map = new Map<string, CachedResponse>();
  private chars = 0;

  constructor(
    private readonly maxEntries = 2000,
    private readonly now: () => number = Date.now,
    private readonly maxChars = DEFAULT_MAX_CHARS,
  ) {}

  get(key: string): CachedResponse | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.delete(key);
      return undefined;
    }
    return hit;
  }

  set(key: string, value: Omit<CachedResponse, 'expires'>, ttlSeconds: number): void {
    this.delete(key);
    if (value.body.length > this.maxChars) return;
    // Oldest first (Map keeps insertion order).
    for (const oldest of this.map.keys()) {
      if (this.map.size < this.maxEntries && this.chars + value.body.length <= this.maxChars) break;
      this.delete(oldest);
    }
    this.map.set(key, { ...value, expires: this.now() + ttlSeconds * 1000 });
    this.chars += value.body.length;
  }

  private delete(key: string): void {
    const cur = this.map.get(key);
    if (!cur) return;
    this.chars -= cur.body.length;
    this.map.delete(key);
  }
}
