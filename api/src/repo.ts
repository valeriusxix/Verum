/**
 * Data access for the public API. Reads only from Postgres (§12): the worker computes every number;
 * nothing here recomputes metrics. Routes depend on the `Repo` interface so they can be tested
 * without a database.
 *
 * Pages hidden by the operator (`projects.hidden_at`) don't exist for any route here.
 */
import {
  MILESTONE_CLOCK_DAYS,
  MILESTONE_STAT_COLUMN,
  milestoneClockStart,
  milestoneDeadline,
  canonicalJson,
  type CanonicalValue,
  type ChainPulseDto,
  type ContractLookupDto,
  type CohortDto,
  type ContractDto,
  type DailyMetricDto,
  type FlagDto,
  type MilestonesDto,
  type OwnershipStatus,
  type ProjectDto,
  type ProjectListItem,
  type ProjectStatsDto,
  type SnapshotDto,
  type SnapshotListItem,
  type SyncDto,
  type SyncStatus,
  type WalletFlag,
  type PriceSource,
  type PendingClaimDto,
  type ChainActivityDto,
  type SealFeedItem,
  KNOWN_SYSTEM_ADDRESSES,
  safeHttpUrl,
  type QieNetwork,
} from '@verum/shared';
import type { Sql } from './db';

export type SortKey = 'organic_wau' | 'growth_7d' | 'd7_retention' | 'verum_score';
export type Range = '7d' | '30d' | '90d' | 'all';

export interface ListParams {
  track?: number;
  sort: SortKey;
  limit: number;
  offset: number;
}

export interface Repo {
  listProjects(p: ListParams): Promise<{ items: ProjectListItem[]; hasMore: boolean }>;
  /** null when the slug doesn't exist. priceSource = source of the most recent priced day. */
  getProject(slug: string): Promise<{ project: ProjectDto; priceSource: PriceSource | null } | null>;
  projectId(slug: string): Promise<number | null>;
  /** The project tracking this (lowercase 0x) contract, or null. */
  contractProject(address: string): Promise<ContractLookupDto['project']>;
  metrics(projectId: number, range: Range, today: string): Promise<DailyMetricDto[]>;
  cohorts(projectId: number): Promise<CohortDto[]>;
  flags(projectId: number, p: { flag?: WalletFlag; limit: number; offset: number }): Promise<{ items: FlagDto[]; hasMore: boolean }>;
  milestones(projectId: number, today: string): Promise<MilestonesDto>;
  snapshots(projectId: number): Promise<SnapshotListItem[]>;
  snapshot(projectId: number, date: string): Promise<SnapshotDto | null>;
  sync(projectId: number): Promise<SyncDto>;
  pulse(): Promise<ChainPulseDto | null>;
  activity(): Promise<ChainActivityDto>;
  /** Newest on-chain Seals across projects (tx_hash set). */
  latestSeals(limit: number): Promise<SealFeedItem[]>;
  /** What an ownership proof for (slug, contract) must bind to; null when the project is unknown. */
  proofTarget(slug: string, contract: string): Promise<ProofTarget | null>;
  saveProof(p: ProofRow): Promise<void>;
  /** Value of one project_stats column for the badge; undefined when the project is unknown. */
  badgeStats(slug: string): Promise<ProjectStatsDto | null | undefined>;
}

export interface ProofTarget {
  projectId: number;
  onchainId: number | null;
  owner: string | null;
  /** Claimed on the current registry network. */
  claimed: boolean;
  /** The project lists this contract on-chain, or Verum tracks it for the project. */
  listed: boolean;
  /** Explorer creator (null if Verum doesn't know the contract, or a factory made it). */
  creator: string | null;
}

export interface ProofRow {
  projectId: number;
  contract: string;
  creator: string;
  owner: string;
  message: string;
  signature: string;
}

const num = (x: unknown): number | null => (x === null || x === undefined ? null : Number(x));
const iso = (d: Date | string | null): string | null => (d === null ? null : new Date(d).toISOString());

/** Worst status wins: error > backfilling > queued > synced. */
const SYNC_ORDER: SyncStatus[] = ['synced', 'queued', 'backfilling', 'error'];
export const combineSync = (rows: { status: SyncStatus; progress: number; last_synced_block: number | null }[]): SyncDto => {
  if (rows.length === 0) return { status: 'queued', last_synced_block: null, progress: 0 };
  const status = rows.reduce<SyncStatus>((w, r) => (SYNC_ORDER.indexOf(r.status) > SYNC_ORDER.indexOf(w) ? r.status : w), 'synced');
  const blocks = rows.map((r) => r.last_synced_block);
  return {
    status,
    last_synced_block: blocks.some((b) => b === null) ? null : Math.min(...(blocks as number[])),
    progress: rows.reduce((s, r) => s + r.progress, 0) / rows.length,
  };
};

/**
 * §6 + owner decision 16 Dec: verified when the owner deployed the contract, is its on-chain owner()
 * (the deployer handed it over), or the deployer signed an ownership proof for this owner.
 */
export const ownershipOf = (
  creator: string | null,
  owner: string | null,
  claimed: boolean,
  hasProof = false,
  onchainOwner: string | null = null,
): OwnershipStatus =>
  !claimed || !owner
    ? 'unclaimed'
    : hasProof || (creator !== null && creator === owner) || (onchainOwner !== null && onchainOwner === owner)
      ? 'owner_verified'
      : 'unverified_claim';

const statsDto = (s: Record<string, unknown>): ProjectStatsDto => ({
  as_of: iso(s.as_of as Date)!,
  raw_dau: Number(s.raw_dau),
  organic_dau: Number(s.organic_dau),
  raw_wau: Number(s.raw_wau),
  organic_wau: Number(s.organic_wau),
  raw_mau: Number(s.raw_mau),
  organic_mau: Number(s.organic_mau),
  growth_7d: num(s.growth_7d),
  cumulative_wallets: Number(s.cumulative_wallets),
  cumulative_organic: Number(s.cumulative_organic),
  tx_count_30d: Number(s.tx_count_30d),
  attester_txs: Number(s.attester_txs ?? 0),
  success_rate_30d: num(s.success_rate_30d),
  qie_volume_30d: String(s.qie_volume_30d),
  qusdc_volume_30d: String(s.qusdc_volume_30d),
  usd_volume_30d: s.usd_volume_30d === null ? null : String(s.usd_volume_30d),
  organic_share_30d: num(s.organic_share_30d),
  d7_retention_30d: num(s.d7_retention_30d),
  top10_share_30d: num(s.top10_share_30d),
  fresh_single_share_30d: num(s.fresh_single_share_30d),
  verum_score: num(s.verum_score),
  score_provisional: Boolean(s.score_provisional),
  flag_counts: s.flag_counts as ProjectStatsDto['flag_counts'],
  top_methods: s.top_methods as ProjectStatsDto['top_methods'],
});

const STATS_COLUMNS = `s.as_of, s.raw_dau, s.organic_dau, s.raw_wau, s.organic_wau, s.raw_mau, s.organic_mau, s.growth_7d,
  s.cumulative_wallets, s.cumulative_organic, s.tx_count_30d, s.attester_txs, s.success_rate_30d, s.qie_volume_30d::text, s.qusdc_volume_30d::text,
  s.usd_volume_30d::text, s.organic_share_30d, s.d7_retention_30d, s.top10_share_30d, s.fresh_single_share_30d, s.verum_score,
  s.score_provisional, s.flag_counts, s.top_methods`;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const createPgRepo = (sql: Sql, registryNetwork: QieNetwork = 'mainnet'): Repo => {
  const ORDER = {
    organic_wau: sql`s.organic_wau`,
    growth_7d: sql`s.growth_7d`,
    d7_retention: sql`s.d7_retention_30d`,
    verum_score: sql`s.verum_score`,
  } as const;

  return {
    async listProjects(p) {
      const rows = await sql`
        select p.slug, p.name, p.track, p.claimed, p.logo_url,
          (select count(*)::int from contracts c where c.project_id = p.id) as contracts,
          (p.claimed and p.owner_address is not null
            and exists (select 1 from contracts c where c.project_id = p.id)
            and not exists (
              select 1 from contracts c where c.project_id = p.id
                and c.creator_address is distinct from p.owner_address
                and c.onchain_owner is distinct from p.owner_address
                and not exists (select 1 from ownership_proofs op
                                where op.project_id = p.id and op.contract = c.address and op.owner = p.owner_address))) as owner_verified,
          s.organic_wau, s.raw_wau, s.growth_7d, s.d7_retention_30d, s.verum_score, s.score_provisional
        from projects p left join project_stats s on s.project_id = p.id
        where p.hidden_at is null and ${p.track === undefined ? sql`true` : sql`p.track = ${p.track}`}
        order by ${ORDER[p.sort]} desc nulls last, p.id
        limit ${p.limit + 1} offset ${p.offset}`;
      const items = rows.slice(0, p.limit).map((r, i) => ({
        rank: p.offset + i + 1,
        slug: r.slug,
        name: r.name,
        track: num(r.track),
        claimed: r.claimed,
        owner_verified: Boolean(r.owner_verified),
        logo_url: safeHttpUrl(r.logo_url),
        contracts: r.contracts,
        organic_wau: num(r.organic_wau),
        raw_wau: num(r.raw_wau),
        growth_7d: num(r.growth_7d),
        d7_retention: num(r.d7_retention_30d),
        verum_score: num(r.verum_score),
        score_provisional: r.score_provisional ?? null,
      }));
      return { items, hasMore: rows.length > p.limit };
    },

    async getProject(slug) {
      const [p] = await sql`
        select id, slug, name, track, owner_address, onchain_project_id::text, claimed, website, repo, logo_url, created_at,
          registry_network
        from projects where slug = ${slug} and hidden_at is null`;
      if (!p) return null;
      const contracts = await sql`
        select c.address, c.label, c.creator_address, c.onchain_owner, c.verified, c.first_block::text, c.last_synced_block::text,
          coalesce(sp.status, 'queued') as status,
          exists (select 1 from ownership_proofs op
                  where op.project_id = c.project_id and op.contract = c.address and op.owner = ${p.owner_address ?? ''}) as proven
        from contracts c left join sync_progress sp on sp.contract = c.address
        where c.project_id = ${p.id} order by c.address`;
      const pending = await sql`
        select pc.contract as address, c.creator_address, c.onchain_owner, h.slug as held_slug, h.name as held_name,
          h.claimed as held_claimed, (c.address is not null) as tracked
        from project_claims pc
        left join contracts c on c.address = pc.contract
        left join projects h on h.id = c.project_id and h.hidden_at is null
        where pc.project_id = ${p.id} and c.project_id is distinct from ${p.id}
        order by pc.contract`;
      const team = await sql`select address from team_wallets where project_id = ${p.id} order by address`;
      const [s] = await sql.unsafe(`select ${STATS_COLUMNS} from project_stats s where s.project_id = $1`, [p.id]);
      const [ps] = await sql`
        select price_source from daily_metrics where project_id = ${p.id} and price_source is not null order by day desc limit 1`;
      const project: ProjectDto = {
        slug: p.slug,
        name: p.name,
        track: num(p.track),
        owner_address: p.owner_address,
        onchain_project_id: num(p.onchain_project_id),
        claimed: p.claimed,
        // Links stored before the http(s)-only rule are dropped here, never rendered (16 Dec review).
        website: safeHttpUrl(p.website),
        repo: safeHttpUrl(p.repo),
        logo_url: safeHttpUrl(p.logo_url),
        created_at: iso(p.created_at)!,
        contracts: contracts.map(
          (c): ContractDto => ({
            address: c.address,
            label: c.label,
            creator_address: c.creator_address,
            verified: c.verified,
            ownership: ownershipOf(c.creator_address, p.owner_address, p.claimed, c.proven, c.onchain_owner),
            onchain_owner: c.onchain_owner,
            first_block: num(c.first_block),
            last_synced_block: num(c.last_synced_block),
            sync_status: c.status,
          }),
        ),
        pending_claims: pending.map(
          (r): PendingClaimDto => ({
            address: r.address,
            creator_address: r.creator_address,
            held_by: r.held_slug ? { slug: r.held_slug, name: r.held_name, claimed: Boolean(r.held_claimed) } : null,
            onchain_owner: r.onchain_owner,
            // No contracts row at all: the registrant listed an address with no code.
            status: r.tracked ? 'held' : 'not_contract',
          }),
        ),
        registry_network: p.claimed ? (p.registry_network as QieNetwork | null) : null,
        team_wallets: team.map((t) => t.address as string),
        stats: s ? statsDto(s) : null,
      };
      return { project, priceSource: (ps?.price_source as PriceSource | undefined) ?? null };
    },

    async projectId(slug) {
      const [p] = await sql`select id from projects where slug = ${slug} and hidden_at is null`;
      return p ? Number(p.id) : null;
    },

    async contractProject(address) {
      const [r] = await sql`
        select p.slug, p.name from contracts c join projects p on p.id = c.project_id
        where c.address = ${address} and p.hidden_at is null`;
      return r ? { slug: r.slug, name: r.name } : null;
    },

    async metrics(projectId, range, today) {
      const days = { '7d': 7, '30d': 30, '90d': 90, all: null }[range];
      const from = days === null ? '0001-01-01' : addDays(today, -(days - 1));
      const rows = await sql`
        select day::text, raw_dau, organic_dau, new_wallets, returning_wallets, tx_count, success_rate,
          qie_volume::text, usd_volume::text, qusdc_volume::text, qie_usd::text, price_source, price_day::text
        from daily_metrics where project_id = ${projectId} and day >= ${from} order by day`;
      return rows.map((r) => ({ ...r, success_rate: num(r.success_rate) }) as DailyMetricDto);
    },

    async cohorts(projectId) {
      const rows = await sql`
        select cohort_day::text, size, d1, d7, d30 from cohorts where project_id = ${projectId} order by cohort_day`;
      return rows.map((r) => ({ cohort_day: r.cohort_day, size: r.size, d1: num(r.d1), d7: num(r.d7), d30: num(r.d30) }));
    },

    async flags(projectId, { flag, limit, offset }) {
      const rows = await sql`
        select address, flag, reason from wallet_flags
        where project_id = ${projectId} ${flag ? sql`and flag = ${flag}` : sql``}
        order by flag, address limit ${limit + 1} offset ${offset}`;
      return { items: rows.slice(0, limit) as unknown as FlagDto[], hasMore: rows.length > limit };
    },

    async milestones(projectId, today) {
      const [s] = await sql.unsafe(`select ${STATS_COLUMNS} from project_stats s where s.project_id = $1`, [projectId]);
      const stats = s ? statsDto(s) : null;
      const rows = await sql`
        select idx, metric, op, target::text, window_days, reached_at, reached_tx
        from milestones where project_id = ${projectId} order by idx`;
      // The project's own clock: from its registration / claim day, never before the winners' date.
      const [proj] = await sql`select registered_at from projects where id = ${projectId}`;
      const starts = milestoneClockStart(proj?.registered_at ?? null);
      const ends = addDays(starts, MILESTONE_CLOCK_DAYS);
      const left = Math.round((Date.parse(`${ends}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      return {
        clock: { starts, ends, days_left: Math.max(0, Math.min(MILESTONE_CLOCK_DAYS, left)) },
        items: rows.map((m) => {
          const col = MILESTONE_STAT_COLUMN[m.metric as keyof typeof MILESTONE_STAT_COLUMN];
          const raw = stats ? (stats as unknown as Record<string, unknown>)[col] : null;
          const current = raw === null || raw === undefined ? null : String(raw);
          const target = Number(m.target);
          return {
            idx: m.idx,
            metric: m.metric,
            op: m.op,
            target: m.target,
            window_days: m.window_days,
            current,
            progress: current === null || !(target > 0) ? null : Math.min(1, Number(current) / target),
            reached_at: iso(m.reached_at),
            reached_tx: m.reached_tx,
            deadline: milestoneDeadline(starts, m.window_days),
          };
        }),
      };
    },

    async snapshots(projectId) {
      // Wallet and tx counts come from the sealed payload: the daily row is recomputed every 10 min.
      const rows = await sql`
        select period_end::text, metrics_hash, tx_hash,
          (payload->'daily_metrics'->>'organic_dau')::int as organic_wallets,
          (payload->'daily_metrics'->>'raw_dau')::int as raw_wallets,
          (payload->'daily_metrics'->>'tx_count')::int as tx_count
        from snapshots where project_id = ${projectId} order by period_end desc`;
      return rows.map((r) => ({
        period_end: r.period_end,
        metrics_hash: r.metrics_hash,
        tx_hash: r.tx_hash,
        organic_wallets: num(r.organic_wallets),
        raw_wallets: num(r.raw_wallets),
        tx_count: num(r.tx_count),
      }));
    },

    async snapshot(projectId, date) {
      const [r] = await sql`
        select period_end::text, metrics_hash, tx_hash, payload from snapshots
        where project_id = ${projectId} and period_end = ${date}`;
      if (!r) return null;
      const daily = ((r.payload as { daily_metrics?: Record<string, unknown> } | null)?.daily_metrics ?? {}) as Record<string, unknown>;
      return {
        period_end: r.period_end,
        metrics_hash: r.metrics_hash,
        tx_hash: r.tx_hash,
        organic_wallets: num(daily.organic_dau),
        raw_wallets: num(daily.raw_dau),
        tx_count: num(daily.tx_count),
        payload: r.payload,
        canonical: canonicalJson(r.payload as CanonicalValue),
      };
    },

    async sync(projectId) {
      const rows = await sql`
        select coalesce(sp.status, 'queued') as status, coalesce(sp.progress, 0) as progress, c.last_synced_block::text
        from contracts c left join sync_progress sp on sp.contract = c.address where c.project_id = ${projectId}`;
      return combineSync(rows.map((r) => ({ status: r.status, progress: Number(r.progress), last_synced_block: num(r.last_synced_block) })));
    },

    async latestSeals(limit) {
      const rows = await sql`
        select p.slug, p.name, s.period_end::text, s.metrics_hash, s.tx_hash,
          -- the sealed numbers, exactly as hashed (not today's recomputed daily row)
          coalesce((s.payload->'daily_metrics'->>'organic_dau')::int, 0) as organic_wallets,
          coalesce((s.payload->'daily_metrics'->>'raw_dau')::int, 0) as raw_wallets,
          coalesce((s.payload->'daily_metrics'->>'tx_count')::int, 0) as tx_count
        from snapshots s
        join projects p on p.id = s.project_id
        where s.tx_hash is not null and p.hidden_at is null
        order by s.period_end desc, p.name
        limit ${limit}`;
      return rows as unknown as SealFeedItem[];
    },

    async activity() {
      const days = await sql`select day::text, total_txs, system_txs from chain_daily order by day`;
      const bots = await sql`select distinct address from wallet_flags where flag = 'bot' order by address limit 5000`;
      return {
        days: days.map((d) => ({
          day: d.day,
          total_txs: d.total_txs,
          system_txs: d.system_txs,
          real_txs: Math.max(0, d.total_txs - d.system_txs),
        })),
        system_addresses: KNOWN_SYSTEM_ADDRESSES.map((a) => a.toLowerCase()),
        bot_wallets: bots.map((b) => b.address as string),
      };
    },

    async pulse() {
      const [p] = await sql`
        select ts, day::text, txs_today, system_txs_today, real_share, qie_usd::text, price_source, oracle_health,
          (select count(*)::int from projects where hidden_at is null) as projects_tracked,
          (select count(*)::int from contracts where project_id is not null) as contracts_tracked
        from chain_pulse order by ts desc limit 1`;
      if (!p) return null;
      return {
        as_of: iso(p.ts)!,
        day: p.day,
        txs_today: p.txs_today,
        system_txs_today: p.system_txs_today,
        real_share: num(p.real_share),
        qie_usd: p.qie_usd,
        price_source: p.price_source,
        oracle_health: p.oracle_health,
        projects_tracked: p.projects_tracked,
        contracts_tracked: p.contracts_tracked,
      };
    },

    async proofTarget(slug, contract) {
      const [p] = await sql`
        select id, onchain_project_id::text, owner_address, (claimed and registry_network = ${registryNetwork}) as claimed
        from projects where slug = ${slug} and hidden_at is null`;
      if (!p) return null;
      const [c] = await sql`select project_id, creator_address from contracts where address = ${contract}`;
      const [claim] = await sql`select 1 from project_claims where project_id = ${p.id} and contract = ${contract}`;
      return {
        projectId: p.id,
        onchainId: num(p.onchain_project_id),
        owner: p.owner_address,
        claimed: Boolean(p.claimed),
        listed: Boolean(claim) || c?.project_id === p.id,
        creator: c?.creator_address ?? null,
      };
    },

    async saveProof(r) {
      await sql`
        insert into ownership_proofs (project_id, contract, creator, owner, message, signature)
        values (${r.projectId}, ${r.contract}, ${r.creator}, ${r.owner}, ${r.message}, ${r.signature})
        on conflict (project_id, contract) do update set
          creator = excluded.creator, owner = excluded.owner, message = excluded.message,
          signature = excluded.signature, created_at = now()`;
    },

    async badgeStats(slug) {
      const [p] = await sql`select id from projects where slug = ${slug} and hidden_at is null`;
      if (!p) return undefined;
      const [s] = await sql.unsafe(`select ${STATS_COLUMNS} from project_stats s where s.project_id = $1`, [p.id]);
      return s ? statsDto(s) : null;
    },
  };
};
