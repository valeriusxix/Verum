/**
 * Public API (§8). JSON, CORS open, `{data, meta:{generated_at, price_source}}`, params validated
 * with the shared zod schemas, responses cached (60 s; badge 10 min; sync 5 s so a backfill
 * progress bar stays live). Reads only from Postgres via `Repo`.
 *
 * One write route (Day 7, owner decision 21 Nov): POST /v1/ownership-proofs stores a contract
 * creator's EIP-191 signature (§6) after checking it. Never cached, rate-limited per IP.
 *
 * Reads are limited per IP too, but only those that miss the cache: a cached answer costs nothing,
 * and README badges reach us from a few shared image proxies (22 Dec 2026 review).
 */
import {
  API_CACHE_SECONDS,
  BADGE_CACHE_SECONDS,
  badgeQuerySchema,
  contractParamSchema,
  flagsQuerySchema,
  latestSealsQuerySchema,
  ownershipProofInputSchema,
  ownershipProofMessage,
  QIE_MAINNET_ID,
  QIE_TESTNET_ID,
  type OwnershipMessageDto,
  type OwnershipProofDto,
  type QieNetwork,
  metricsQuerySchema,
  projectsListQuerySchema,
  slugSchema,
  snapshotParamsSchema,
  type ApiError,
  type PriceSource,
} from '@verum/shared';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { getConnInfo } from '@hono/node-server/conninfo';
import { verifyMessage, type Hex } from 'viem';
import { z } from 'zod';
import { badgeContent, renderBadge } from './badge';
import { TtlCache } from './cache';
import { RateLimiter, rateKey } from './ratelimit';
import { ownershipOf, type Repo } from './repo';

const SYNC_CACHE_SECONDS = 5;

class HttpError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 429,
    readonly code: ApiError['error']['code'],
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
  }
}

const parse = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> => {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new HttpError(400, 'bad_request', 'invalid parameters', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
};

/** Opaque list cursor: base64url({"o": offset}). */
export const encodeCursor = (offset: number) => Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
const decodeCursor = (cursor: string | undefined): number => {
  if (!cursor) return 0;
  try {
    const o = (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isInteger(o) && o >= 0 && o <= 1_000_000) return o;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'bad_request', 'invalid cursor');
};

export interface AppOptions {
  now?: () => number;
  cache?: TtlCache;
  log?: (msg: string) => void;
  /** Registry that ownership proofs bind to; null = proofs disabled (no registry deployed). */
  registry?: { network: QieNetwork; address: string } | null;
  /** Ownership-proof submissions allowed per IP per minute. */
  proofRateLimit?: number;
  /** Reads that miss the cache allowed per IP per minute. */
  readRateLimit?: number;
  /**
   * Reverse proxies in front of the API that append to X-Forwarded-For (Railway's edge: 1). The
   * client IP is read that many entries from the RIGHT: entries further left are whatever the client
   * sent and can be faked, so they never pick the rate-limit bucket.
   */
  trustedProxyHops?: number;
}

/** The query parameters each route reads. Any other is dropped from the cache key, so it can't bypass the cache. */
const ROUTE_PARAMS: readonly (readonly [RegExp, readonly string[]])[] = [
  [/^\/v1\/projects$/, ['cursor', 'limit', 'sort', 'track']],
  [/^\/v1\/projects\/[^/]+\/metrics$/, ['range']],
  [/^\/v1\/projects\/[^/]+\/flags$/, ['cursor', 'flag', 'limit']],
  [/^\/v1\/projects\/[^/]+\/ownership-message$/, ['contract']],
  [/^\/v1\/seals\/latest$/, ['limit']],
  [/^\/badge\/[^/]+$/, ['metric']],
];

/** `%71iedex` and `qiedex` are the same page: one spelling per path segment. */
const normalizeSegment = (seg: string): string => {
  try {
    return encodeURIComponent(decodeURIComponent(seg));
  } catch {
    return seg;
  }
};

/** Path + the parameters its route reads (the first of each, as the routes do), sorted: equal requests share one cache entry. */
export const cacheKey = (url: string): string => {
  const u = new URL(url);
  const path = u.pathname.split('/').map(normalizeSegment).join('/');
  const names = ROUTE_PARAMS.find(([re]) => re.test(path))?.[1] ?? [];
  const params = names.flatMap((k) => {
    const v = u.searchParams.get(k);
    return v === null ? [] : [[k, v]];
  });
  const qs = new URLSearchParams(params).toString();
  return qs ? `${path}?${qs}` : path;
};

/** The client IP as seen by the nearest trusted proxy; see AppOptions.trustedProxyHops. */
export const clientIp = (forwardedFor: string | undefined, hops: number, fallback: string): string => {
  const list = (forwardedFor ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (hops <= 0 || list.length === 0) return fallback;
  return list[Math.max(0, list.length - hops)] ?? fallback;
};

const ownershipMessageQuerySchema = z.object({ contract: contractParamSchema.shape.address });

export const createApp = (repo: Repo, opts: AppOptions = {}) => {
  const now = opts.now ?? Date.now;
  const cache = opts.cache ?? new TtlCache();
  const log = opts.log ?? ((m: string) => console.error(m));
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const ok = <T,>(c: Context, data: T, priceSource: PriceSource | null = null, extra: { next_cursor?: string | null } = {}) =>
    c.json({ data, meta: { generated_at: new Date(now()).toISOString(), price_source: priceSource, ...extra } });
  const registry = opts.registry ?? null;
  const proofLimiter = new RateLimiter(opts.proofRateLimit ?? 10, 60_000, now);
  const readLimiter = new RateLimiter(opts.readRateLimit ?? 240, 60_000, now);
  const limitKey = (c: Context) => {
    let socketIp = 'local';
    try {
      socketIp = getConnInfo(c).remote.address ?? 'local';
    } catch {
      /* not served by @hono/node-server (tests) */
    }
    return rateKey(clientIp(c.req.header('x-forwarded-for'), opts.trustedProxyHops ?? 1, socketIp));
  };
  const projectIdOr404 = async (slug: string) => {
    const id = await repo.projectId(slug);
    if (id === null) throw new HttpError(404, 'not_found', `project "${slug}" not found`);
    return id;
  };

  const app = new Hono();
  app.use('*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'], allowHeaders: ['content-type'] }));

  // The API serves data, never a page: nothing here may run, load anything or be framed.
  app.use('*', async (c, next) => {
    await next();
    const h = c.res.headers;
    h.set('x-content-type-options', 'nosniff');
    h.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox");
    h.set('referrer-policy', 'no-referrer');
    h.set('strict-transport-security', 'max-age=31536000');
  });

  // Writes are never cached.
  app.use('*', async (c, next) => {
    await next();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) c.res.headers.set('cache-control', 'no-store');
  });

  // Cache successful GETs by `cacheKey`; every response says how long it may be cached. HEAD runs the
  // same handlers (Hono drops the body afterwards), so it goes through the cache as well.
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const path = c.req.path;
    if (path === '/health') return next(); // the host's health check: no limit, no cache
    const ttl = path.startsWith('/badge/') ? BADGE_CACHE_SECONDS : path.endsWith('/sync') ? SYNC_CACHE_SECONDS : API_CACHE_SECONDS;
    const key = cacheKey(c.req.url);
    const hit = cache.get(key);
    if (hit) {
      return new Response(hit.body, {
        status: hit.status,
        headers: {
          'content-type': hit.contentType,
          'cache-control': `public, max-age=${ttl}`,
          'access-control-allow-origin': '*',
          'x-cache': 'HIT',
        },
      });
    }
    if (!readLimiter.take(limitKey(c))) throw new HttpError(429, 'rate_limited', 'too many requests; try again in a minute');
    await next();
    if (c.res.status === 200) {
      const body = await c.res.clone().text();
      cache.set(key, { status: 200, body, contentType: c.res.headers.get('content-type') ?? 'application/json' }, ttl);
      c.res.headers.set('cache-control', `public, max-age=${ttl}`);
    } else {
      c.res.headers.set('cache-control', 'no-store');
    }
    c.res.headers.set('x-cache', 'MISS');
  });

  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/', (c) =>
    c.json({
      name: 'Verum API',
      about: "What's real on QIE. Public traction ledger for QIE mainnet projects.",
      endpoints: [
        'GET /v1/projects?track=&sort=organic_wau|growth_7d|d7_retention|verum_score&limit=50&cursor=',
        'GET /v1/projects/:slug',
        'GET /v1/projects/:slug/metrics?range=7d|30d|90d|all',
        'GET /v1/projects/:slug/cohorts',
        'GET /v1/projects/:slug/flags?flag=team|bot|burst|fresh_single&limit=1000&cursor=',
        'GET /v1/projects/:slug/milestones',
        'GET /v1/projects/:slug/snapshots',
        'GET /v1/projects/:slug/snapshots/:date',
        'GET /v1/projects/:slug/sync',
        'GET /v1/contracts/:address',
        'GET /v1/projects/:slug/ownership-message?contract=',
        'POST /v1/ownership-proofs {slug, contract, signature}',
        'GET /v1/chain/pulse',
        'GET /v1/chain/activity',
        'GET /v1/seals/latest?limit=12',
        'GET /badge/:slug.svg?metric=organic_wau|organic_mau|verum_score|cumulative_wallets|tx_count_30d|usd_volume_30d|d7_retention',
      ],
    }),
  );

  app.get('/v1/projects', async (c) => {
    const q = parse(projectsListQuerySchema, c.req.query());
    const offset = decodeCursor(q.cursor);
    const { items, hasMore } = await repo.listProjects({ track: q.track, sort: q.sort, limit: q.limit, offset });
    return ok(c, { items, next_cursor: hasMore ? encodeCursor(offset + q.limit) : null });
  });

  app.get('/v1/projects/:slug', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    const found = await repo.getProject(slug);
    if (!found) throw new HttpError(404, 'not_found', `project "${slug}" not found`);
    // Source of the most recent day's price, the same rule as /metrics (§4.3: always say which).
    return ok(c, found.project, found.priceSource);
  });

  app.get('/v1/projects/:slug/metrics', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    const { range } = parse(metricsQuerySchema, c.req.query());
    const rows = await repo.metrics(await projectIdOr404(slug), range, today());
    const latestPriced = [...rows].reverse().find((r) => r.price_source !== null);
    return ok(c, rows, latestPriced?.price_source ?? null);
  });

  app.get('/v1/projects/:slug/cohorts', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    return ok(c, await repo.cohorts(await projectIdOr404(slug)));
  });

  app.get('/v1/projects/:slug/flags', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    const { flag, limit, cursor } = parse(flagsQuerySchema, c.req.query());
    const offset = decodeCursor(cursor);
    const { items, hasMore } = await repo.flags(await projectIdOr404(slug), { flag, limit, offset });
    return ok(c, items, null, { next_cursor: hasMore ? encodeCursor(offset + limit) : null });
  });

  app.get('/v1/projects/:slug/milestones', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    return ok(c, await repo.milestones(await projectIdOr404(slug), today()));
  });

  app.get('/v1/projects/:slug/snapshots', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    return ok(c, await repo.snapshots(await projectIdOr404(slug)));
  });

  app.get('/v1/projects/:slug/snapshots/:date', async (c) => {
    const { slug, date } = parse(snapshotParamsSchema, { slug: c.req.param('slug'), date: c.req.param('date') });
    const snap = await repo.snapshot(await projectIdOr404(slug), date);
    if (!snap) throw new HttpError(404, 'not_found', `no Seal for "${slug}" on ${date}`);
    return ok(c, snap);
  });

  app.get('/v1/projects/:slug/sync', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    return ok(c, await repo.sync(await projectIdOr404(slug)));
  });

  app.get('/v1/contracts/:address', async (c) => {
    const { address } = parse(contractParamSchema, { address: c.req.param('address') });
    return ok(c, { address, project: await repo.contractProject(address) });
  });

  /**
   * The exact message a contract's creator signs to prove a claimed project owns it (§6). Bound
   * to the on-chain project id, its current owner and the registry, so it can't be replayed.
   */
  const proofContext = async (slug: string, contract: string) => {
    if (!registry) throw new HttpError(404, 'not_found', 'no registry configured; ownership proofs are disabled');
    const t = await repo.proofTarget(slug, contract);
    if (!t) throw new HttpError(404, 'not_found', `project "${slug}" not found`);
    if (!t.claimed || !t.owner || t.onchainId === null) {
      throw new HttpError(400, 'bad_request', `project "${slug}" is not claimed on the ${registry.network} registry`);
    }
    if (!t.listed) throw new HttpError(400, 'bad_request', `project "${slug}" has not registered ${contract} on-chain`);
    if (!t.creator) {
      throw new HttpError(400, 'bad_request', `creator of ${contract} is unknown (not tracked yet, or deployed by a factory)`);
    }
    const dto: OwnershipMessageDto = {
      message: ownershipProofMessage({
        chainId: registry.network === 'mainnet' ? QIE_MAINNET_ID : QIE_TESTNET_ID,
        registry: registry.address,
        projectId: t.onchainId,
        slug,
        contract,
        owner: t.owner,
      }),
      contract,
      creator: t.creator,
      owner: t.owner,
      chain_id: registry.network === 'mainnet' ? QIE_MAINNET_ID : QIE_TESTNET_ID,
      registry: registry.address,
    };
    return { target: t, dto };
  };

  app.get('/v1/projects/:slug/ownership-message', async (c) => {
    const slug = parse(slugSchema, c.req.param('slug'));
    const { contract } = parse(ownershipMessageQuerySchema, c.req.query());
    return ok(c, (await proofContext(slug, contract)).dto);
  });

  app.post('/v1/ownership-proofs', bodyLimit({ maxSize: 4096, onError: () => { throw new HttpError(400, 'bad_request', 'body too large'); } }), async (c) => {
    if (!proofLimiter.take(limitKey(c))) throw new HttpError(429, 'rate_limited', 'too many ownership proofs; try again in a minute');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new HttpError(400, 'bad_request', 'expected a JSON body');
    }
    const input = parse(ownershipProofInputSchema, body);
    const { target, dto } = await proofContext(input.slug, input.contract);
    // EOA signatures only: a contract's creator (Blockscout creator_address_hash) is the wallet that
    // sent the deploy tx. Factory-made contracts have no creator to sign and are rejected above.
    const valid = await verifyMessage({ address: dto.creator as Hex, message: dto.message, signature: input.signature as Hex }).catch(() => false);
    if (!valid) throw new HttpError(403, 'forbidden', `signature is not from ${dto.creator}, the creator of ${dto.contract}`);
    await repo.saveProof({
      projectId: target.projectId,
      contract: dto.contract,
      creator: dto.creator,
      owner: dto.owner,
      message: dto.message,
      signature: input.signature.toLowerCase(),
    });
    log(`[api] ownership proof stored: ${input.slug} ${dto.contract}`);
    const out: OwnershipProofDto = {
      slug: input.slug,
      contract: dto.contract,
      creator: dto.creator,
      owner: dto.owner,
      ownership: ownershipOf(dto.creator, dto.owner, true, true),
    };
    return ok(c, out);
  });

  app.get('/v1/chain/pulse', async (c) => {
    const pulse = await repo.pulse();
    if (!pulse) throw new HttpError(404, 'not_found', 'no chain pulse recorded yet');
    return ok(c, pulse, pulse.price_source);
  });

  app.get('/v1/chain/activity', async (c) => ok(c, await repo.activity()));

  app.get('/v1/seals/latest', async (c) => {
    const { limit } = parse(latestSealsQuerySchema, c.req.query());
    return ok(c, await repo.latestSeals(limit));
  });

  app.get('/badge/:file', async (c) => {
    const m = /^(.+)\.svg$/.exec(c.req.param('file'));
    if (!m) throw new HttpError(404, 'not_found', 'badge URLs end in .svg');
    const { metric } = parse(badgeQuerySchema, c.req.query());
    const slug = slugSchema.safeParse(m[1]);
    const stats = slug.success ? await repo.badgeStats(slug.data) : undefined;
    // An unknown project still gets a valid "not found" image with status 200 (as shields.io does):
    // GitHub's image proxy shows a broken image for non-2xx, and only 200s are cached here.
    const svg = renderBadge(badgeContent(stats, metric));
    return c.body(svg, 200, { 'content-type': 'image/svg+xml; charset=utf-8' });
  });

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'no such endpoint' } } satisfies ApiError, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message, ...(err.issues ? { issues: err.issues } : {}) } } satisfies ApiError, err.status);
    }
    log(`[api] ${c.req.method} ${c.req.path} failed: ${err instanceof Error ? err.stack : String(err)}`);
    return c.json({ error: { code: 'internal', message: 'internal error' } } satisfies ApiError, 500);
  });

  return app;
};
