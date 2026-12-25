/**
 * Public API response shapes (§8). Every response is `{ data, meta: { generated_at, price_source } }`.
 * Exact-precision numbers (QIE, QUSDC, USD amounts, prices) travel as decimal strings.
 */
import type { MilestoneMetric, WalletFlag } from './metrics';
import type { QieNetwork } from './chains';
import type { PriceSource } from './schemas';

export interface ApiMeta {
  generated_at: string;
  price_source: PriceSource | null;
}

export interface ApiEnvelope<T> {
  data: T;
  meta: ApiMeta;
}

export interface ApiError {
  error: { code: 'bad_request' | 'not_found' | 'forbidden' | 'rate_limited' | 'internal'; message: string; issues?: unknown };
}

/** Headline numbers, from the latest rollup (null until a project has been rolled up). */
export interface ProjectStatsDto {
  as_of: string;
  raw_dau: number;
  organic_dau: number;
  raw_wau: number;
  organic_wau: number;
  raw_mau: number;
  organic_mau: number;
  /** Of organic_mau: accounts whose app paid the gas; they never sent a tx to the project themselves. */
  gas_free_mau: number;
  growth_7d: number | null;
  cumulative_wallets: number;
  cumulative_organic: number;
  tx_count_30d: number;
  /** Verum's own page only: the attester's Seal/milestone txs, all time, kept out of every metric (§9). */
  attester_txs: number;
  success_rate_30d: number | null;
  qie_volume_30d: string;
  qusdc_volume_30d: string;
  usd_volume_30d: string | null;
  organic_share_30d: number | null;
  d7_retention_30d: number | null;
  top10_share_30d: number | null;
  fresh_single_share_30d: number | null;
  verum_score: number | null;
  /** True until a D7 window has passed: the UI must show a "provisional" badge (owner, 20 Nov). */
  score_provisional: boolean;
  flag_counts: Record<WalletFlag, number>;
  top_methods: { method: string; count: number }[];
}

export interface ProjectListItem {
  rank: number;
  slug: string;
  name: string;
  track: number | null;
  claimed: boolean;
  /** Claimed, and every contract's creator is the owner or signed a proof for this owner. */
  owner_verified: boolean;
  logo_url: string | null;
  contracts: number;
  organic_wau: number | null;
  raw_wau: number | null;
  growth_7d: number | null;
  d7_retention: number | null;
  verum_score: number | null;
  score_provisional: boolean | null;
}

export interface ProjectsPage {
  items: ProjectListItem[];
  next_cursor: string | null;
}

export type OwnershipStatus = 'owner_verified' | 'unverified_claim' | 'unclaimed';

export interface ContractDto {
  address: string;
  label: string | null;
  creator_address: string | null;
  verified: boolean | null;
  ownership: OwnershipStatus;
  /** The contract's current on-chain `owner()` (Ownable), if it has one (lowercase). */
  onchain_owner: string | null;
  first_block: number | null;
  last_synced_block: number | null;
  sync_status: SyncStatus;
}

export type SyncStatus = 'queued' | 'backfilling' | 'synced' | 'error';

export interface ProjectDto {
  slug: string;
  name: string;
  track: number | null;
  owner_address: string | null;
  onchain_project_id: number | null;
  claimed: boolean;
  website: string | null;
  repo: string | null;
  logo_url: string | null;
  created_at: string;
  contracts: ContractDto[];
  /**
   * Contracts this project registered on-chain that Verum keeps in another, claimed project (owner
   * decision 21 Nov: unclaimed pages always yield; between claimed projects a contract moves only to
   * an owner who created it, or who proved it with a creator signature).
   */
  pending_claims: PendingClaimDto[];
  /** Registry the claim lives on (testnet until the Day 9 mainnet deploy); null if unclaimed. */
  registry_network: QieNetwork | null;
  /** Wallets the owner declared as team in metadataURI (flagged `team`, §5.3). */
  team_wallets: string[];
  stats: ProjectStatsDto | null;
}

export interface PendingClaimDto {
  address: string;
  creator_address: string | null;
  held_by: { slug: string; name: string; claimed: boolean } | null;
  /** The contract's current on-chain `owner()`, if it has one (lowercase). */
  onchain_owner: string | null;
  /** 'held' = kept by another project (or unassigned) until the claim rule is met; 'not_contract' = no code there. */
  status: 'held' | 'not_contract';
}

/** GET /v1/projects/:slug/ownership-message?contract= : the exact text the creator must sign. */
export interface OwnershipMessageDto {
  message: string;
  contract: string;
  creator: string;
  owner: string;
  chain_id: number;
  registry: string;
}

/** POST /v1/ownership-proofs response. */
export interface OwnershipProofDto {
  slug: string;
  contract: string;
  creator: string;
  owner: string;
  ownership: OwnershipStatus;
}

export interface DailyMetricDto {
  day: string;
  raw_dau: number;
  organic_dau: number;
  new_wallets: number;
  returning_wallets: number;
  tx_count: number;
  success_rate: number | null;
  qie_volume: string;
  usd_volume: string | null;
  qusdc_volume: string;
  qie_usd: string | null;
  price_source: PriceSource | null;
  price_day: string | null;
}

export interface CohortDto {
  cohort_day: string;
  size: number;
  d1: number | null;
  d7: number | null;
  d30: number | null;
}

export interface FlagDto {
  address: string;
  flag: WalletFlag;
  reason: string;
}

export interface MilestoneDto {
  idx: number;
  metric: MilestoneMetric;
  op: '>=';
  target: string;
  window_days: number;
  current: string | null;
  progress: number | null;
  reached_at: string | null;
  reached_tx: string | null;
  /** The milestone can be marked until this UTC day (exclusive): clock start + window_days. */
  deadline: string;
}

export interface MilestonesDto {
  /** The project's own clock: from its registration / claim day (never before the winners' date). */
  clock: { starts: string; ends: string; days_left: number };
  items: MilestoneDto[];
}

export interface SnapshotListItem {
  period_end: string;
  metrics_hash: string;
  tx_hash: string | null;
  /** The numbers that were sealed (from the hashed payload), not today's recomputed row. */
  organic_wallets: number | null;
  raw_wallets: number | null;
  tx_count: number | null;
}

/** GET /v1/seals/latest (owner decision 27 Nov): newest on-chain Seals across all projects. */
export interface SealFeedItem {
  slug: string;
  name: string;
  period_end: string;
  metrics_hash: string;
  tx_hash: string;
  organic_wallets: number;
  raw_wallets: number;
  tx_count: number;
}

export interface SnapshotDto extends SnapshotListItem {
  payload: unknown;
  /** The exact bytes that were hashed: keccak256(utf8(canonical)) must equal metrics_hash. */
  canonical: string;
}

export interface SyncDto {
  status: SyncStatus;
  last_synced_block: number | null;
  progress: number;
}

/**
 * GET /v1/chain/activity (owner decision 22 Nov): last 90 complete UTC days, oldest first, for the
 * landing scene's terrain (§7.4), plus the addresses its particles mark as noise.
 */
export interface ChainActivityDto {
  days: { day: string; total_txs: number; system_txs: number; real_txs: number }[];
  /** Known system addresses (§4.5), lowercase. */
  system_addresses: string[];
  /** Wallets flagged `bot` in any tracked project, lowercase (capped at 5,000). */
  bot_wallets: string[];
}

export interface ChainPulseDto {
  as_of: string;
  day: string;
  txs_today: number;
  system_txs_today: number;
  /** Share of today's txs not involving known system addresses (§4.5). */
  real_share: number | null;
  qie_usd: string | null;
  price_source: PriceSource | null;
  oracle_health: {
    feed: string;
    address: string;
    answer: string | null;
    updated_at: string | null;
    age_seconds: number | null;
    stale: boolean;
  }[];
  projects_tracked: number;
  contracts_tracked: number;
}

/**
 * GET /v1/contracts/:address (added 21 Nov, owner-approved): which project tracks this contract.
 * The omnibox routes a pasted address to /p/:slug when indexed, otherwise to /peek/:address (§7.6).
 * An untracked contract is a valid answer (`project: null`, status 200), not an error.
 */
export interface ContractLookupDto {
  address: string;
  project: { slug: string; name: string } | null;
}
