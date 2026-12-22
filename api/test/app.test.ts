import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectStatsDto } from '@verum/shared';
import { privateKeyToAccount } from 'viem/accounts';
import { cacheKey, clientIp, createApp, encodeCursor } from '../src/app';
import { TtlCache } from '../src/cache';
import { dbTls, unverifiedDb } from '../src/db';
import { RateLimiter, rateKey } from '../src/ratelimit';
import { combineSync, ownershipOf, type ProofRow, type Repo } from '../src/repo';

const NOW = Date.parse('2026-11-20T12:00:00Z');

const stats = (over: Partial<ProjectStatsDto> = {}): ProjectStatsDto => ({
  as_of: '2026-11-20T11:50:00.000Z', raw_dau: 6, organic_dau: 6, raw_wau: 17, organic_wau: 17, raw_mau: 35, organic_mau: 35,
  growth_7d: -0.15, cumulative_wallets: 282, cumulative_organic: 251, tx_count_30d: 2406, attester_txs: 0, success_rate_30d: 0.998,
  qie_volume_30d: '84255.3958', qusdc_volume_30d: '5258.222441', usd_volume_30d: '16022.473703', organic_share_30d: 1,
  d7_retention_30d: 0, top10_share_30d: 0.976, fresh_single_share_30d: 0.028, verum_score: 55.0452, score_provisional: false,
  flag_counts: { team: 2, bot: 10, burst: 20, fresh_single: 4 }, top_methods: [], ...over,
});

// Test-only keys (well-known Hardhat accounts 0 and 1). Never funded on QIE.
const CREATOR = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const STRANGER = privateKeyToAccount('0x59c47ca5d4bb6b2c3e7b6c2b6ed4d2c3d0c95b0a6b1b8e0a7fd6b8b9a0b7c0d1');
const OWNER = '0x7bb1c5aab342892829e7d845bf094ca4a3a12465';
const CONTRACT = '0x08cd2e72e156d8563b4351eb4065c262a9f553ef';
const REGISTRY = { network: 'testnet' as const, address: '0xf5b151fccf3c4b79345643f634f29a584d461390' };
const saved: ProofRow[] = [];

const calls: string[] = [];
const fakeRepo: Repo = {
  async listProjects(p) {
    calls.push(`list:${p.sort}:${p.limit}:${p.offset}:${p.track ?? '-'}`);
    const all = ['a-proj', 'b-proj', 'c-proj'].map((slug, i) => ({
      rank: i + 1, slug, name: slug, track: 5, claimed: false, owner_verified: false, logo_url: null, contracts: 1,
      organic_wau: 10 - i, raw_wau: 12, growth_7d: null, d7_retention: null, verum_score: 50, score_provisional: false,
    }));
    const items = all.slice(p.offset, p.offset + p.limit).map((x, i) => ({ ...x, rank: p.offset + i + 1 }));
    return { items, hasMore: p.offset + p.limit < all.length };
  },
  async getProject(slug) {
    return slug === 'qiedex'
      ? { project: { slug, name: 'QIEDEX', track: null, owner_address: null, onchain_project_id: null, claimed: false, website: null,
          repo: null, logo_url: null, created_at: '2026-11-19T00:00:00.000Z', contracts: [], pending_claims: [], registry_network: null,
          team_wallets: [], stats: stats() }, priceSource: 'oracle' }
      : null;
  },
  async projectId(slug) {
    calls.push(`id:${slug}`);
    return slug === 'qiedex' ? 2 : null;
  },
  async contractProject(address) {
    calls.push(`contract:${address}`);
    return address === '0x08cd2e72e156d8563b4351eb4065c262a9f553ef' ? { slug: 'qiedex', name: 'QIEDEX' } : null;
  },
  async metrics(_id, range, today) {
    calls.push(`metrics:${range}:${today}`);
    return [
      { day: '2026-11-19', raw_dau: 5, organic_dau: 5, new_wallets: 1, returning_wallets: 4, tx_count: 9, success_rate: 1, qie_volume: '1',
        usd_volume: '0.16', qusdc_volume: '0', qie_usd: '0.16', price_source: 'oracle', price_day: '2026-11-19' },
      { day: '2026-11-20', raw_dau: 2, organic_dau: 2, new_wallets: 0, returning_wallets: 2, tx_count: 3, success_rate: 1, qie_volume: '0',
        usd_volume: '0', qusdc_volume: '0', qie_usd: '0.164', price_source: 'explorer', price_day: '2026-11-20' },
    ];
  },
  async cohorts() { return []; },
  async flags(_id, p) {
    calls.push(`flags:${p.flag ?? '-'}:${p.limit}:${p.offset}`);
    const all = ['0xabc', '0xabd', '0xabe'].map((address) => ({ address, flag: 'bot' as const, reason: '250 txs within 24 h' }));
    return { items: all.slice(p.offset, p.offset + p.limit), hasMore: p.offset + p.limit < all.length };
  },
  async milestones() { return { clock: { starts: '2026-12-10', ends: '2027-03-10', days_left: 90 }, items: [] }; },
  async snapshots() { return []; },
  async snapshot(_id, date) {
    return date === '2026-11-19'
      ? { period_end: date, metrics_hash: '0x' + '1'.repeat(64), tx_hash: null, organic_wallets: null, raw_wallets: null, tx_count: null, payload: { b: 1, a: 2 }, canonical: '{"a":2,"b":1}' }
      : null;
  },
  async sync() { return { status: 'backfilling', last_synced_block: null, progress: 0.4 }; },
  async pulse() {
    return { as_of: '2026-11-20T11:50:00.000Z', day: '2026-11-20', txs_today: 1640, system_txs_today: 550, real_share: 0.665,
      qie_usd: '0.1644', price_source: 'explorer', oracle_health: [], projects_tracked: 3, contracts_tracked: 5 };
  },
  async latestSeals(limit) {
    calls.push(`seals:${limit}`);
    return [{ slug: 'qiedex', name: 'QIEDEX', period_end: '2026-11-26', metrics_hash: '0x' + '2'.repeat(64), tx_hash: '0x' + '3'.repeat(64),
      organic_wallets: 5, raw_wallets: 6, tx_count: 9 }];
  },
  async activity() {
    return { days: [{ day: '2026-11-19', total_txs: 1772, system_txs: 560, real_txs: 1212 }],
      system_addresses: ['0x725ccc2c1c86c9bc31a90020128d99ff8d351aa0'], bot_wallets: [] };
  },
  async proofTarget(slug, contract) {
    if (slug === 'mine') {
      return { projectId: 7, onchainId: 3, owner: OWNER, claimed: true, listed: contract === CONTRACT,
        creator: contract === CONTRACT ? CREATOR.address.toLowerCase() : null };
    }
    if (slug === 'qiedex') return { projectId: 2, onchainId: null, owner: null, claimed: false, listed: true, creator: CREATOR.address.toLowerCase() };
    return null;
  },
  async saveProof(r) { saved.push(r); },
  async badgeStats(slug) {
    if (slug === 'qiedex') return stats();
    if (slug === 'broq') return stats({ verum_score: 55.6, score_provisional: true });
    if (slug === 'fresh') return null;
    return undefined;
  },
};

const app = () => createApp(fakeRepo, { now: () => NOW, cache: new TtlCache(100, () => NOW), log: () => {} });
const get = async (a: ReturnType<typeof app>, path: string) => {
  const res = await a.request(`http://api.test${path}`);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* svg */ }
  return { res, text, json };
};

test('envelope: {data, meta:{generated_at, price_source}} on every success', async () => {
  const { res, json } = await get(app(), '/v1/projects/qiedex');
  assert.equal(res.status, 200);
  assert.equal(json.data.slug, 'qiedex');
  assert.deepEqual(Object.keys(json.meta).sort(), ['generated_at', 'price_source']);
  assert.equal(json.meta.generated_at, '2026-11-20T12:00:00.000Z');
  assert.equal(json.meta.price_source, 'oracle', 'project detail says which price source its USD figures use');
});

test('metrics: range validated, today passed in UTC, meta.price_source = latest priced day', async () => {
  const a = app();
  const { json } = await get(a, '/v1/projects/qiedex/metrics?range=7d');
  assert.equal(json.data.length, 2);
  assert.equal(json.meta.price_source, 'explorer');
  assert.ok(calls.includes('metrics:7d:2026-11-20'));
  const bad = await get(a, '/v1/projects/qiedex/metrics?range=1y');
  assert.equal(bad.res.status, 400);
  assert.equal(bad.json.error.code, 'bad_request');
  assert.equal(bad.json.error.issues[0].path, 'range');
});

test('bad slug -> 400; unknown project -> 404 with a JSON error', async () => {
  const a = app();
  assert.equal((await get(a, '/v1/projects/Bad_Slug')).res.status, 400);
  const nf = await get(a, '/v1/projects/nope-nope/cohorts');
  assert.equal(nf.res.status, 404);
  assert.deepEqual(nf.json, { error: { code: 'not_found', message: 'project "nope-nope" not found' } });
  assert.equal((await get(a, '/v1/nothing-here')).res.status, 404);
});

test('flags filter validated against the four §5.3 flags', async () => {
  const a = app();
  assert.equal((await get(a, '/v1/projects/qiedex/flags?flag=bot')).res.status, 200);
  assert.ok(calls.includes('flags:bot:1000:0'));
  assert.equal((await get(a, '/v1/projects/qiedex/flags?flag=whale')).res.status, 400);
});

test('projects: sort/limit validated, opaque cursor pages through', async () => {
  const a = app();
  const p1 = await get(a, '/v1/projects?sort=verum_score&limit=2');
  assert.deepEqual(p1.json.data.items.map((x: any) => x.rank), [1, 2]);
  assert.equal(p1.json.data.next_cursor, encodeCursor(2));
  const p2 = await get(a, `/v1/projects?sort=verum_score&limit=2&cursor=${p1.json.data.next_cursor}`);
  assert.deepEqual(p2.json.data.items.map((x: any) => [x.rank, x.slug]), [[3, 'c-proj']]);
  assert.equal(p2.json.data.next_cursor, null);
  assert.equal((await get(a, '/v1/projects?sort=hype')).res.status, 400);
  assert.equal((await get(a, '/v1/projects?limit=1000')).res.status, 400);
  assert.equal((await get(a, '/v1/projects?cursor=garbage')).res.status, 400);
});

test('snapshot: canonical payload served; unknown date -> 404; bad date -> 400', async () => {
  const a = app();
  const s = await get(a, '/v1/projects/qiedex/snapshots/2026-11-19');
  assert.equal(s.json.data.canonical, '{"a":2,"b":1}');
  assert.equal((await get(a, '/v1/projects/qiedex/snapshots/2026-11-18')).res.status, 404);
  assert.equal((await get(a, '/v1/projects/qiedex/snapshots/yesterday')).res.status, 400);
});

test('caching: 60 s for data, 5 s for sync, 10 min for badges; second hit served from cache; errors not cached', async () => {
  const a = app();
  const first = await get(a, '/v1/projects/qiedex/cohorts');
  assert.equal(first.res.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(first.res.headers.get('x-cache'), 'MISS');
  const n = calls.length;
  const second = await get(a, '/v1/projects/qiedex/cohorts');
  assert.equal(second.res.headers.get('x-cache'), 'HIT');
  assert.equal(calls.length, n, 'repo not called again');
  assert.equal(second.text, first.text);
  assert.equal((await get(a, '/v1/projects/qiedex/sync')).res.headers.get('cache-control'), 'public, max-age=5');
  assert.equal((await get(a, '/badge/qiedex.svg')).res.headers.get('cache-control'), 'public, max-age=600');
  assert.equal((await get(a, '/v1/projects/nope-nope')).res.headers.get('cache-control'), 'no-store');
});

test('CORS is open', async () => {
  const res = await app().request('http://api.test/v1/chain/pulse', { headers: { origin: 'https://example.com' } });
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('pulse carries its price source into meta', async () => {
  const { json } = await get(app(), '/v1/chain/pulse');
  assert.equal(json.meta.price_source, 'explorer');
  assert.equal(json.data.real_share, 0.665);
});

test('badge: SVG for known, provisional, indexing and unknown projects', async () => {
  const a = app();
  const ok = await get(a, '/badge/qiedex.svg');
  assert.equal(ok.res.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.match(ok.text, /aria-label="Verum WAU: 17"/);
  assert.match(ok.text, /fill="#4FD6B0"/);
  const prov = await get(a, '/badge/broq.svg?metric=verum_score');
  assert.match(prov.text, /Verum score: 56 · provisional/);
  assert.match((await get(a, '/badge/fresh.svg')).text, /Verum WAU: indexing/);
  const unknown = await get(a, '/badge/nope-nope.svg');
  assert.equal(unknown.res.status, 200, 'GitHub shows a broken image for non-2xx badges');
  assert.match(unknown.text, /^<svg/);
  assert.match(unknown.text, /Verum: not found/);
  assert.equal((await get(a, '/badge/qiedex.svg?metric=hype')).res.status, 400);
  assert.equal((await get(a, '/badge/qiedex.png')).res.status, 404);
});

test('sync status: worst contract wins; block is the slowest contract', () => {
  assert.deepEqual(
    combineSync([
      { status: 'synced', progress: 1, last_synced_block: 100 },
      { status: 'backfilling', progress: 0.5, last_synced_block: null },
    ]),
    { status: 'backfilling', last_synced_block: null, progress: 0.75 },
  );
  assert.equal(combineSync([{ status: 'synced', progress: 1, last_synced_block: 100 }, { status: 'synced', progress: 1, last_synced_block: 90 }]).last_synced_block, 90);
});

test('ownership: creator = owner -> verified; otherwise unverified claim; no owner -> unclaimed', () => {
  assert.equal(ownershipOf('0xa', '0xa', true), 'owner_verified');
  assert.equal(ownershipOf('0xb', '0xa', true), 'unverified_claim');
  assert.equal(ownershipOf('0xa', null, false), 'unclaimed');
});

test('contract lookup: tracked -> its project; untracked -> project null (200); bad checksum or non-address -> 400', async () => {
  const a = app();
  const hit = await get(a, '/v1/contracts/0x08cd2e72e156D8563B4351eb4065C262A9f553Ef');
  assert.equal(hit.res.status, 200);
  assert.deepEqual(hit.json.data, { address: '0x08cd2e72e156d8563b4351eb4065c262a9f553ef', project: { slug: 'qiedex', name: 'QIEDEX' } });
  const miss = await get(a, '/v1/contracts/0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5');
  assert.equal(miss.res.status, 200);
  assert.equal(miss.json.data.project, null);
  // A mixed-case address with a wrong checksum is rejected, never silently re-checksummed (§12).
  assert.equal((await get(a, '/v1/contracts/0x08CD2e72e156D8563B4351eb4065C262A9f553Ef')).res.status, 400);
  assert.equal((await get(a, '/v1/contracts/qiedex')).res.status, 400);
});

const post = async (a: ReturnType<typeof app>, path: string, body: unknown, ip = '1.2.3.4') => {
  const res = await a.request(`http://api.test${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body),
  });
  return { res, json: (await res.json()) as any };
};
const proofApp = (limit?: number) =>
  createApp(fakeRepo, { now: () => NOW, cache: new TtlCache(100, () => NOW), log: () => {}, registry: REGISTRY, proofRateLimit: limit });

test('ownership message binds contract, on-chain id, owner, registry and chain', async () => {
  const { res, json } = await get(proofApp(), `/v1/projects/mine/ownership-message?contract=${CONTRACT}`);
  assert.equal(res.status, 200);
  assert.equal(json.data.creator, CREATOR.address.toLowerCase());
  assert.equal(json.data.chain_id, 1983);
  assert.equal(
    json.data.message,
    [
      'Verum ownership proof',
      '',
      'I created contract 0x08cd2e72e156D8563B4351eb4065C262A9f553Ef and confirm it belongs to the Verum project "mine" (#3), owned by 0x7bb1c5aaB342892829e7d845bF094CA4a3a12465.',
      '',
      'Registry: 0xF5B151fCcf3C4b79345643f634f29A584d461390',
      'Chain: 1983',
    ].join('\n'),
  );
  const a = proofApp();
  assert.equal((await get(a, '/v1/projects/qiedex/ownership-message?contract=' + CONTRACT)).res.status, 400, 'unclaimed project');
  assert.equal((await get(a, '/v1/projects/mine/ownership-message?contract=0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5')).res.status, 400, 'not listed');
  assert.equal((await get(a, '/v1/projects/nope-nope/ownership-message?contract=' + CONTRACT)).res.status, 404);
  assert.equal((await get(app(), '/v1/projects/mine/ownership-message?contract=' + CONTRACT)).res.status, 404, 'no registry configured');
});

test('ownership proof: creator signature stored; wrong signer -> 403; never cached; rate-limited', async () => {
  const a = proofApp(3);
  const { json: m } = await get(a, `/v1/projects/mine/ownership-message?contract=${CONTRACT}`);
  const good = await CREATOR.signMessage({ message: m.data.message });
  const bad = await STRANGER.signMessage({ message: m.data.message });

  const forged = await post(a, '/v1/ownership-proofs', { slug: 'mine', contract: CONTRACT, signature: bad });
  assert.equal(forged.res.status, 403);
  assert.equal(forged.json.error.code, 'forbidden');
  assert.equal(saved.length, 0);

  const okRes = await post(a, '/v1/ownership-proofs', { slug: 'mine', contract: CONTRACT, signature: good });
  assert.equal(okRes.res.status, 200);
  assert.equal(okRes.res.headers.get('cache-control'), 'no-store');
  assert.equal(okRes.json.data.ownership, 'owner_verified');
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.owner, OWNER);
  assert.equal(saved[0]!.message, m.data.message);

  assert.equal((await post(a, '/v1/ownership-proofs', { slug: 'mine', contract: CONTRACT, signature: '0x12' })).res.status, 400);
  assert.equal((await post(a, '/v1/ownership-proofs', { slug: 'mine', contract: CONTRACT, signature: good })).res.status, 429, '4th call in a minute');
  assert.equal((await post(a, '/v1/ownership-proofs', { slug: 'mine', contract: CONTRACT, signature: good }, '5.6.7.8')).res.status, 200, 'other IP');

  const pre = await a.request('http://api.test/v1/ownership-proofs', {
    method: 'OPTIONS', headers: { origin: 'https://verum.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });
  assert.match(pre.headers.get('access-control-allow-methods') ?? '', /POST/);
});

test('ownership: a creator proof for the current owner also verifies', () => {
  assert.equal(ownershipOf('0xb', '0xa', true, true), 'owner_verified');
  assert.equal(ownershipOf('0xb', '0xa', false, true), 'unclaimed');
});

test('chain activity: real = total - system, served with the noise addresses', async () => {
  const { res, json } = await get(app(), '/v1/chain/activity');
  assert.equal(res.status, 200);
  assert.deepEqual(json.data.days[0], { day: '2026-11-19', total_txs: 1772, system_txs: 560, real_txs: 1212 });
  assert.deepEqual(json.data.system_addresses, ['0x725ccc2c1c86c9bc31a90020128d99ff8d351aa0']);
});

test('latest seals: limit validated (default 12, max 50)', async () => {
  const a = app();
  const r = await get(a, '/v1/seals/latest');
  assert.equal(r.res.status, 200);
  assert.equal(r.json.data[0].slug, 'qiedex');
  assert.ok(calls.includes('seals:12'));
  assert.equal((await get(a, '/v1/seals/latest?limit=51')).res.status, 400);
});

test('rate-limit IP: the entry added by the trusted proxy, never a client-supplied one', () => {
  // The client sends "6.6.6.6"; Railway's edge appends the real address.
  assert.equal(clientIp('6.6.6.6, 1.2.3.4', 1, 'sock'), '1.2.3.4');
  assert.equal(clientIp('1.2.3.4', 1, 'sock'), '1.2.3.4');
  assert.equal(clientIp(undefined, 1, 'sock'), 'sock');
  assert.equal(clientIp('6.6.6.6, 1.2.3.4', 0, 'sock'), 'sock', 'no proxy: socket address');
});

test('cache key: unknown query params are ignored and known ones sorted, so the cache cannot be bypassed', () => {
  assert.equal(cacheKey('http://api.test/v1/chain/pulse?bust=1'), '/v1/chain/pulse');
  assert.equal(cacheKey('http://api.test/v1/projects?sort=growth_7d&x=2&limit=5'), '/v1/projects?limit=5&sort=growth_7d');
  assert.equal(cacheKey('http://api.test/v1/projects?limit=5&sort=growth_7d'), cacheKey('http://api.test/v1/projects?sort=growth_7d&limit=5'));
});

test('ownership: the contract\'s on-chain owner() counts like the deployer (owner decision 16 Dec)', () => {
  assert.equal(ownershipOf('0xdeployer', '0xa', true, false, '0xa'), 'owner_verified');
  assert.equal(ownershipOf('0xdeployer', '0xa', true, false, '0xb'), 'unverified_claim');
  assert.equal(ownershipOf('0xdeployer', '0xa', true, false, null), 'unverified_claim');
});

// ---- 22 Dec 2026 review

test('cache: params a route does not read, repeats, encodings and HEAD all share one entry', async () => {
  const app = createApp(fakeRepo, { now: () => NOW });
  calls.length = 0;
  for (const u of ['/v1/projects/qiedex/metrics', '/v1/projects/qiedex/metrics?limit=1', '/v1/projects/qiedex/metrics?limit=2', '/v1/projects/%71iedex/metrics?x=1']) {
    assert.equal((await app.request(u)).status, 200);
  }
  const head = await app.request('/v1/projects/qiedex/metrics', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(calls.filter((c) => c.startsWith('metrics')).length, 1);
  assert.equal(cacheKey('http://x/v1/projects?limit=5&limit=6&range=7d'), '/v1/projects?limit=5');
  assert.notEqual(cacheKey('http://x/v1/projects/a%2Fb'), cacheKey('http://x/v1/projects/a/b'));
});

test('cache: bounded by size as well as entries', () => {
  const cache = new TtlCache(10, () => 0, 100);
  const put = (k: string, n: number) => cache.set(k, { status: 200, body: 'x'.repeat(n), contentType: 'text/plain' }, 60);
  put('a', 60);
  put('b', 60);
  assert.equal(cache.get('a'), undefined, 'the oldest makes room');
  assert.ok(cache.get('b'));
  put('huge', 101);
  assert.equal(cache.get('huge'), undefined);
  assert.ok(cache.get('b'), 'an oversized body evicts nothing');
  put('b', 10);
  put('c', 90);
  assert.ok(cache.get('b') && cache.get('c'), 'replacing an entry frees its old size');
});

test('reads: limited per IP on cache misses only; the health check is exempt', async () => {
  const app = createApp(fakeRepo, { now: () => NOW, readRateLimit: 3 });
  const get = (path: string, ip = '203.0.113.7') => app.request(path, { headers: { 'x-forwarded-for': ip } });
  for (let i = 0; i < 10; i++) assert.equal((await get('/v1/projects/qiedex')).status, 200);
  assert.equal((await get('/v1/projects/nope-a')).status, 404);
  assert.equal((await get('/v1/projects/nope-b')).status, 404);
  const limited = await get('/v1/projects/nope-c');
  assert.equal(limited.status, 429);
  assert.equal(((await limited.json()) as { error: { code: string } }).error.code, 'rate_limited');
  assert.equal((await get('/v1/projects/qiedex')).status, 200, 'cached answers still work');
  assert.equal((await get('/v1/projects/nope-c', '203.0.113.8')).status, 404);
  assert.equal((await get('/health')).status, 200);
});

test('rate-limit key: IPv4 as is, IPv6 by /64', () => {
  assert.equal(rateKey('203.0.113.7'), '203.0.113.7');
  assert.equal(rateKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(rateKey('2001:db8:0:1::5'), rateKey('2001:0db8:0000:0001:ffff:ffff:ffff:ffff'));
  assert.notEqual(rateKey('2001:db8:0:1::5'), rateKey('2001:db8:0:2::5'));
  assert.equal(rateKey('::1'), '0:0:0:0::/64');
  let t = 0;
  const l = new RateLimiter(1, 1000, () => t);
  assert.deepEqual([l.take('a'), l.take('a'), l.take('b')], [true, false, true]);
  t = 1000;
  assert.equal(l.take('a'), true);
});

test('flags: paged with an opaque cursor in meta; data stays an array', async () => {
  const app = createApp(fakeRepo, { now: () => NOW });
  type Page = { data: { address: string }[]; meta: { next_cursor: string | null } };
  const one = (await (await app.request('/v1/projects/qiedex/flags?limit=2')).json()) as Page;
  assert.deepEqual(one.data.map((f) => f.address), ['0xabc', '0xabd']);
  assert.ok(one.meta.next_cursor);
  const two = (await (await app.request(`/v1/projects/qiedex/flags?limit=2&cursor=${one.meta.next_cursor}`)).json()) as Page;
  assert.deepEqual(two.data.map((f) => f.address), ['0xabe']);
  assert.equal(two.meta.next_cursor, null);
  assert.equal((await app.request('/v1/projects/qiedex/flags?limit=1001')).status, 400);
});

test('security headers: on data, badges and errors', async () => {
  const app = createApp(fakeRepo, { now: () => NOW });
  for (const u of ['/v1/projects/qiedex', '/badge/qiedex.svg', '/v1/projects/nope', '/nowhere']) {
    const h = (await app.request(u)).headers;
    assert.equal(h.get('x-content-type-options'), 'nosniff', u);
    assert.match(h.get('content-security-policy') ?? '', /default-src 'none'.*frame-ancestors 'none'/, u);
    assert.ok(h.get('strict-transport-security'), u);
  }
});

test('database TLS: the CA may be PEM text (also with literal \\n) and is then enforced', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';
  assert.deepEqual(dbTls(pem), { ca: pem, rejectUnauthorized: true });
  assert.deepEqual(dbTls(pem.replaceAll('\n', '\\n')), { ca: pem, rejectUnauthorized: true });
  assert.equal(dbTls(undefined), 'require');
  assert.throws(() => dbTls('/no/such/file.crt'), 'a wrong path must not fall back to an unverified connection');
  assert.equal(unverifiedDb('postgres://u:p@db.example.com:5432/x'), true);
  assert.equal(unverifiedDb('postgres://u:p@db.example.com:5432/x', pem), false);
  assert.equal(unverifiedDb('postgres://u:p@localhost:5432/x'), false);
});
