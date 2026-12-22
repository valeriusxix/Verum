/**
 * Registration encodings shared by the /register form (web), the registry listener (worker) and
 * the API. All decided by the owner on 21 Nov 2026:
 *
 *  - Milestone targets (`uint256`): counts as plain integers, USD in whole dollars, D7 retention in
 *    basis points (20% = 2000). The attester passes values in the same units to `markMilestone`.
 *  - `metadataURI`: the §6 JSON (name, track, repo, site, logo, team wallets) inline as a
 *    `data:application/json;base64,…` URI, so there's nothing to host.
 *  - Ownership proof (§6): when a contract's creator isn't the project owner, the owner signs this
 *    EIP-191 message from the creator wallet; the API verifies it off-chain.
 */
import { base64 } from '@scure/base';
import { getAddress, type Hex } from 'viem';
import { MAX_MILESTONE_WINDOW_DAYS } from './limits';
import type { MilestoneMetric } from './metrics';
import { MAX_MILESTONES } from './metrics';
import { encodeMilestoneMetric } from './registry';
import { httpUrlSchema, projectMetadataSchema, type ProjectMetadata } from './schemas';

// ---------------------------------------------------------------- milestone targets

export type MilestoneUnit = 'count' | 'usd' | 'bps';

export const MILESTONE_TARGET_UNITS: Readonly<Record<MilestoneMetric, MilestoneUnit>> = {
  organic_wau: 'count',
  organic_mau: 'count',
  cumulative_wallets: 'count',
  tx_count_30d: 'count',
  usd_volume_30d: 'usd',
  d7_retention: 'bps',
};

const BPS = 10_000;

/**
 * Display value -> on-chain target. `d7_retention` takes a ratio (0.2 = 20%). Rounded to the unit;
 * a target must be ≥ 1 unit (the registry rejects 0).
 */
export const encodeMilestoneTarget = (metric: MilestoneMetric, value: number): bigint => {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`milestone target must be positive, got ${value}`);
  const unit = MILESTONE_TARGET_UNITS[metric];
  if (unit === 'bps' && value > 1) throw new Error(`d7_retention target is a ratio (0–1), got ${value}`);
  const n = Math.round(unit === 'bps' ? value * BPS : value);
  if (n < 1) throw new Error(`milestone target rounds to 0 (${metric} ${value})`);
  return BigInt(n);
};

/** On-chain target -> display value (D7 back to a ratio). */
export const decodeMilestoneTarget = (metric: MilestoneMetric, target: bigint): number =>
  MILESTONE_TARGET_UNITS[metric] === 'bps' ? Number(target) / BPS : Number(target);

/**
 * Current metric value -> `markMilestone(value)`. Floored, so a value just under the target never
 * rounds up past it (the registry requires value ≥ target).
 */
export const encodeMilestoneValue = (metric: MilestoneMetric, value: number): bigint => {
  if (!Number.isFinite(value) || value < 0) return 0n;
  return BigInt(Math.floor(MILESTONE_TARGET_UNITS[metric] === 'bps' ? value * BPS : value));
};

export interface MilestoneArg {
  metric: Hex;
  target: bigint;
  windowDays: number;
  reachedAt: bigint;
}

export const EMPTY_MILESTONE: MilestoneArg = { metric: `0x${'0'.repeat(64)}`, target: 0n, windowDays: 0, reachedAt: 0n };

export interface MilestoneInput {
  metric: MilestoneMetric;
  /** Display units: count, whole USD, or a ratio for d7_retention. */
  target: number;
  window_days: number;
}

/** Up to 3 inputs -> the fixed `Milestone[3]` argument, unset slots zeroed (§6). */
export const toMilestoneArgs = (inputs: readonly MilestoneInput[]): [MilestoneArg, MilestoneArg, MilestoneArg] => {
  if (inputs.length > MAX_MILESTONES) throw new Error(`at most ${MAX_MILESTONES} milestones`);
  const out: MilestoneArg[] = inputs.map((m) => {
    if (!Number.isInteger(m.window_days) || m.window_days < 1 || m.window_days > MAX_MILESTONE_WINDOW_DAYS) {
      throw new Error(`window_days must be 1–${MAX_MILESTONE_WINDOW_DAYS}`);
    }
    return { metric: encodeMilestoneMetric(m.metric), target: encodeMilestoneTarget(m.metric, m.target), windowDays: m.window_days, reachedAt: 0n };
  });
  while (out.length < MAX_MILESTONES) out.push(EMPTY_MILESTONE);
  return out as [MilestoneArg, MilestoneArg, MilestoneArg];
};

/**
 * Presets for /register, after the hackathon's milestone kinds (wallet growth, transaction volume,
 * recurring users, monthly usage) and Hackathon 1's examples (100 unique users, 500+ txs).
 * Window = the 90-day milestone clock.
 */
export const MILESTONE_PRESETS: readonly (MilestoneInput & { label: string })[] = [
  { label: '100 Verum wallets', metric: 'cumulative_wallets', target: 100, window_days: 90 },
  { label: '500 txs in 30 days', metric: 'tx_count_30d', target: 500, window_days: 90 },
  { label: '50 Verum MAU', metric: 'organic_mau', target: 50, window_days: 90 },
  { label: '25 Verum WAU', metric: 'organic_wau', target: 25, window_days: 90 },
  { label: 'D7 retention 20%', metric: 'd7_retention', target: 0.2, window_days: 90 },
  { label: '$10,000 volume in 30 days', metric: 'usd_volume_30d', target: 10_000, window_days: 90 },
];

// ---------------------------------------------------------------- metadataURI

export const METADATA_URI_PREFIX = 'data:application/json;base64,';
/** Keeps the registration tx small; the JSON is a handful of short fields. */
export const MAX_METADATA_URI_LENGTH = 4096;

/** Fixed key order, optional keys omitted: the same input always gives the same URI. */
export const encodeMetadataURI = (m: ProjectMetadata): string => {
  const json = JSON.stringify({
    name: m.name,
    track: m.track,
    ...(m.repo ? { repo: m.repo } : {}),
    ...(m.site ? { site: m.site } : {}),
    ...(m.logo ? { logo: m.logo } : {}),
    team_wallets: m.team_wallets,
  });
  const uri = METADATA_URI_PREFIX + base64.encode(new TextEncoder().encode(json));
  if (uri.length > MAX_METADATA_URI_LENGTH) throw new Error('metadata too large');
  return uri;
};

/**
 * Accepts our base64 data URI, a plain `data:application/json,` URI, or bare JSON. Anything else
 * (an http link, malformed JSON, a bad field) gives null: the registration still counts, with
 * its slug as the name.
 */
export const decodeMetadataURI = (uri: string): ProjectMetadata | null => {
  if (uri.length > MAX_METADATA_URI_LENGTH) return null;
  let json: string;
  try {
    if (uri.startsWith(METADATA_URI_PREFIX)) json = new TextDecoder().decode(base64.decode(uri.slice(METADATA_URI_PREFIX.length)));
    else if (uri.startsWith('data:application/json,')) json = decodeURIComponent(uri.slice('data:application/json,'.length));
    else if (uri.trimStart().startsWith('{')) json = uri;
    else return null;
    const parsed: unknown = JSON.parse(json);
    // A bad link (not http/https) is dropped on its own; it doesn't throw away the name and track.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const o = parsed as Record<string, unknown>;
      for (const k of ['repo', 'site', 'logo'] as const) {
        if (k in o && (typeof o[k] !== 'string' || !httpUrlSchema.safeParse(o[k]).success)) delete o[k];
      }
    }
    const r = projectMetadataSchema.safeParse(parsed);
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- claim rule (owner decision 16 Dec 2026)

/** How strong a project's claim to a contract is. Higher wins; equal claims leave it where it is. */
export const CLAIM_RANK = { none: 0, former: 1, controls: 2, assigned: 3 } as const;
export type ClaimRank = (typeof CLAIM_RANK)[keyof typeof CLAIM_RANK];

/**
 * Strength of `owner`'s claim to a contract. The wallet in control is the contract's current
 * on-chain `owner()`, or its deployer when it has none:
 *   3 assigned : the wallet in control signed an ownership proof for this project
 *   2 controls : the project's owner IS the wallet in control
 *   1 former   : the deployer (or a proof it signed), after `owner()` moved to someone else
 *   0 none
 * Ranked since the 22 Dec 2026 review: under the 16 Dec rule the deployer and the current owner()
 * both simply "qualified", so a contract both of them listed changed page on every pass.
 */
export const claimRank = (
  owner: string | null,
  contract: { creator: string | null; onchainOwner?: string | null },
  hasProof: boolean,
): ClaimRank => {
  const o = owner?.toLowerCase() ?? null;
  const creator = contract.creator?.toLowerCase() ?? null;
  const control = contract.onchainOwner?.toLowerCase() ?? creator;
  if (hasProof && control === creator) return CLAIM_RANK.assigned;
  if (o !== null && o === control) return CLAIM_RANK.controls;
  if (hasProof || (o !== null && o === creator)) return CLAIM_RANK.former;
  return CLAIM_RANK.none;
};

/**
 * May `owner` (the registering project's owner wallet) take this tracked contract from a
 * pre-indexed page? Yes if it deployed it (explorer creator), is its current on-chain `owner()`
 * (the deployer handed it over), or holds a creator-signed ownership proof. Shared by the worker
 * (which enforces it) and the /register form (which explains it before anything is signed).
 */
export const qualifiesForContract = (
  owner: string | null,
  contract: { creator: string | null; onchainOwner?: string | null },
  hasProof: boolean,
): boolean => claimRank(owner, contract, hasProof) > CLAIM_RANK.none;

// ---------------------------------------------------------------- ownership proof (§6)

export interface OwnershipProofFields {
  chainId: number;
  registry: string;
  projectId: number;
  slug: string;
  contract: string;
  owner: string;
}

/**
 * The exact EIP-191 (`personal_sign`) text the contract creator signs. It binds the contract, the
 * project, its current owner and the registry, so it can't be replayed for another project or
 * owner. If ownership is transferred, the proof no longer matches and must be signed again.
 */
export const ownershipProofMessage = (f: OwnershipProofFields): string =>
  [
    'Verum ownership proof',
    '',
    `I created contract ${getAddress(f.contract)} and confirm it belongs to the Verum project "${f.slug}" (#${f.projectId}), owned by ${getAddress(f.owner)}.`,
    '',
    `Registry: ${getAddress(f.registry)}`,
    `Chain: ${f.chainId}`,
  ].join('\n');
