/**
 * Registry listener (§3): mirrors VerumRegistry events into Postgres.
 *
 *  - Reads logs with `eth_getLogs` in 10,000-block ranges (§4.2), from the stored cursor, re-reading
 *    the last REORG_DEPTH_BLOCKS each pass. Every handler is idempotent, so a re-read is harmless.
 *  - The registry can live on a different network from the data (until Day 9: testnet registry,
 *    mainnet contracts; owner decision 21 Nov). Contract checks always use the DATA explorer.
 *  - Ownership (§6): a new contract's creator comes from the explorer's `creator_address_hash`;
 *    the API reports `owner_verified` when creator = owner or a creator signature is on file.
 *  - Claim conflicts follow `decideClaim` (claims.ts).
 *  - Anyone can register anything, so an event is untrusted input. One that can't be stored is
 *    recorded in `registry_failed_events` and skipped; it never holds up the events after it
 *    (22 Dec 2026 review).
 */
import { MAX_METADATA_URI_LENGTH, REORG_DEPTH_BLOCKS, decodeMetadataURI, qualifiesForContract, type QieNetwork } from '@verum/shared';
import { formatLog, numberToHex, type PublicClient } from 'viem';
import { isDbUnavailable, type Db, type Sql } from '../db';
import type { ExplorerApi } from '../explorer/api';
import type { Logger } from '../log';
import { uniqueSlug } from '../preindex';
import { decideClaim } from './claims';
import { decodeRegistryLogs, type RegistryEvent } from './events';

export const LOG_RANGE_BLOCKS = 10_000;

export interface RegistryDeps {
  sql: Sql;
  /** Client on the REGISTRY network. */
  client: Pick<PublicClient, 'getBlockNumber' | 'request'>;
  /** Explorer on the DATA network (contract checks). */
  api: Pick<ExplorerApi, 'address'>;
  /** JSON-RPC on the DATA network: a contract's on-chain owner() for the claim rule. */
  dataClient: Pick<PublicClient, 'request'>;
  log: Logger;
  registry: { network: QieNetwork; address: string; deployBlock: number };
}

export interface RegistryPassResult {
  events: number;
  /** Events that could not be stored (kept in registry_failed_events). */
  failed: number;
  /** Contracts newly assigned to a project (backfills to start). */
  newContracts: number;
  head: number;
}

// ---------------------------------------------------------------- helpers

const projectByOnchainId = async (db: Db, d: RegistryDeps, id: number) => {
  const [p] = await db<{ id: number; slug: string; owner_address: string | null }[]>`
    select id, slug, owner_address from projects where registry_network = ${d.registry.network} and onchain_project_id = ${id}`;
  return p ?? null;
};

/** Metadata fields + team wallets from a metadataURI. Undecodable metadata keeps the slug as name. */
const applyMetadata = async (db: Db, projectId: number, slug: string, uri: string) => {
  const meta = decodeMetadataURI(uri);
  // The raw string is kept only if it can be stored: Postgres text can't hold NUL.
  const storable = uri.length <= MAX_METADATA_URI_LENGTH && !uri.includes('\0');
  await db`
    update projects set
      metadata_uri = ${storable ? uri : null},
      name = ${meta?.name ?? slug},
      track = ${meta?.track ?? null},
      repo = ${meta?.repo ?? null},
      website = ${meta?.site ?? null},
      logo_url = ${meta?.logo ?? null}
    where id = ${projectId}`;
  await db`delete from team_wallets where project_id = ${projectId}`;
  const team = [...new Set(meta?.team_wallets ?? [])];
  if (team.length) {
    await db`insert into team_wallets ${db(team.map((address) => ({ project_id: projectId, address })))} on conflict do nothing`;
  }
  return meta;
};

/** Drops a pre-indexed page whose last contract was claimed by someone else. */
const dropEmptyUnclaimed = async (db: Db, projectId: number | null) => {
  if (projectId === null) return;
  await db`
    delete from projects p where p.id = ${projectId} and not p.claimed
      and not exists (select 1 from contracts c where c.project_id = p.id)`;
};

/** `owner()` selector (Ownable). */
const OWNER_SELECTOR = '0x8da5cb5b';
/** A cached owner() answer is re-read after this long (ownership can be transferred). */
export const ONCHAIN_OWNER_TTL_MS = 10 * 60_000;
/** Contracts on claimed pages have owner() re-read this often, so "verified" doesn't outlive a transfer. */
export const OWNER_REFRESH_MS = 60 * 60_000;
/** At most this many refreshed per pass (every 30 s): 1,200 an hour. */
const OWNER_REFRESH_BATCH = 10;

/**
 * The contract's current on-chain `owner()` (lowercase), or null if it has none / reverts / is zero.
 * Cached on the contracts row for ONCHAIN_OWNER_TTL_MS. An RPC failure keeps the cached value.
 */
export const contractOwner = async (d: RegistryDeps, contract: string): Promise<string | null> => {
  const [c] = await d.sql<{ onchain_owner: string | null; checked: Date | null }[]>`
    select onchain_owner, onchain_owner_checked_at as checked from contracts where address = ${contract}`;
  if (c?.checked && Date.now() - c.checked.getTime() < ONCHAIN_OWNER_TTL_MS) return c.onchain_owner;
  let owner: string | null = null;
  try {
    const raw = (await d.dataClient.request({
      method: 'eth_call',
      params: [{ to: contract as `0x${string}`, data: OWNER_SELECTOR }, 'latest'],
    })) as string;
    if (/^0x[0-9a-fA-F]{64}$/.test(raw)) {
      const a = `0x${raw.slice(-40).toLowerCase()}`;
      owner = /^0x0{40}$/.test(a) ? null : a;
    }
  } catch (err) {
    // A revert means "no owner()": cache null. A network error: keep what we had and retry later.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/revert|execution|invalid opcode|out of gas/i.test(msg)) return c?.onchain_owner ?? null;
  }
  await d.sql`update contracts set onchain_owner = ${owner}, onchain_owner_checked_at = now() where address = ${contract}`;
  return owner;
};

/** Re-reads owner() for contracts on claimed pages that haven't been checked for OWNER_REFRESH_MS. */
export const refreshOwners = async (d: RegistryDeps): Promise<void> => {
  // Random order: a contract whose check keeps failing can't keep the others from being refreshed.
  const rows = await d.sql<{ address: string }[]>`
    select c.address from contracts c
    join projects p on p.id = c.project_id and p.claimed and p.registry_network = ${d.registry.network}
    where c.onchain_owner_checked_at is null or c.onchain_owner_checked_at < ${new Date(Date.now() - OWNER_REFRESH_MS)}
    order by random() limit ${OWNER_REFRESH_BATCH}`;
  for (const r of rows) await contractOwner(d, r.address);
};

/** Next look at a listed address that couldn't be tracked: after 1, 2, 4… minutes, at most 6 hours. */
const deferClaimCheck = (d: RegistryDeps, projectId: number, contract: string) => d.sql`
  update project_claims set
    next_check_at = now() + least(interval '6 hours', interval '1 minute' * power(2, least(check_attempts, 10))),
    check_attempts = check_attempts + 1
  where project_id = ${projectId} and contract = ${contract}`;

/**
 * Applies the claim rule for one (project, contract). Returns true if the contract was newly
 * attached to the project. Explorer lookups happen only for contracts Verum doesn't track yet.
 */
export const resolveClaim = async (d: RegistryDeps, projectId: number, contract: string): Promise<boolean> => {
  const [p] = await d.sql<{ owner_address: string | null }[]>`select owner_address from projects where id = ${projectId}`;
  if (!p) return false;
  const [cur] = await d.sql<
    { project_id: number | null; creator_address: string | null; holder_claimed: boolean | null; holder_owner: string | null; holder_proof: boolean }[]
  >`
    select c.project_id, c.creator_address, h.owner_address as holder_owner,
      (h.claimed and h.registry_network = ${d.registry.network}) as holder_claimed,
      exists (select 1 from ownership_proofs op
              where op.project_id = h.id and op.contract = c.address and op.owner = h.owner_address) as holder_proof
    from contracts c left join projects h on h.id = c.project_id
    where c.address = ${contract}`;
  const [proof] = await d.sql`
    select 1 from ownership_proofs where project_id = ${projectId} and contract = ${contract} and owner = ${p.owner_address ?? ''}`;

  const decision = decideClaim({
    projectId,
    owner: p.owner_address,
    hasProof: Boolean(proof),
    current: cur
      ? {
          projectId: cur.project_id,
          creator: cur.creator_address,
          holderClaimed: Boolean(cur.holder_claimed),
          holderOwner: cur.holder_owner,
          holderHasProof: cur.holder_proof,
          // Always compared: the current owner() outranks a deployer that handed the contract over.
          onchainOwner: cur.project_id === projectId ? null : await contractOwner(d, contract),
        }
      : null,
  });

  switch (decision.action) {
    case 'keep':
    case 'held':
      return false;
    case 'move':
      await d.sql.begin(async (tx) => {
        await tx`update contracts set project_id = ${projectId} where address = ${contract}`;
        await dropEmptyUnclaimed(tx, decision.from);
      });
      d.log.info('contract claimed', { contract, project_id: projectId, from: decision.from });
      return true;
    case 'track': {
      const info = await d.api.address(contract, { priority: 'high' });
      if (!info.is_contract) {
        d.log.warn('registered address is not a contract; not tracked', { contract, project_id: projectId });
        await deferClaimCheck(d, projectId, contract);
        return false;
      }
      await d.sql.begin(async (tx) => {
        await tx`
          insert into contracts (address, project_id, label, creator_address, verified)
          values (${contract}, ${projectId}, ${info.name ?? null}, ${info.creator_address_hash?.toLowerCase() ?? null}, ${info.is_verified ?? false})
          on conflict (address) do nothing`;
        await tx`insert into sync_progress (contract) values (${contract}) on conflict do nothing`;
      });
      await contractOwner(d, contract); // for the ownership status shown on the dashboard
      d.log.info('tracking registered contract', { contract, project_id: projectId, creator: info.creator_address_hash });
      return true;
    }
  }
};

// ---------------------------------------------------------------- event handlers

/** Unix seconds of a registry-network block, or null if it can't be read. */
const blockTime = async (d: RegistryDeps, block: number): Promise<Date | null> => {
  try {
    const b = (await d.client.request({ method: 'eth_getBlockByNumber', params: [numberToHex(block), false] })) as { timestamp?: string } | null;
    return b?.timestamp ? new Date(Number(BigInt(b.timestamp)) * 1000) : null;
  } catch {
    return null;
  }
};

interface SlugHolder {
  id: number;
  claimed: boolean;
  registry_network: string | null;
  owner_address: string | null;
  onchain_slug: string | null;
  onchain_id: string | null;
}

const slugHolder = async (db: Db, slug: string): Promise<SlugHolder | null> => {
  const [h] = await db<SlugHolder[]>`
    select id, claimed, registry_network, owner_address, onchain_slug, onchain_project_id::text as onchain_id
    from projects where slug = ${slug}`;
  return h ?? null;
};

/**
 * May `owner` take the URL of this unclaimed page? The same test as for its contracts: the wallet
 * deployed, or is the on-chain owner() of, at least one of them. A page with no contracts left, or a
 * released claim by the same owner, has nobody else to protect.
 */
const mayTakePage = async (d: RegistryDeps, page: SlugHolder, owner: string): Promise<boolean> => {
  if (page.owner_address === owner) return true;
  const contracts = await d.sql<{ address: string; creator_address: string | null }[]>`
    select address, creator_address from contracts where project_id = ${page.id} order by address`;
  if (contracts.length === 0) return true;
  if (contracts.some((c) => qualifiesForContract(owner, { creator: c.creator_address }, false))) return true;
  for (const c of contracts) {
    if (qualifiesForContract(owner, { creator: null, onchainOwner: await contractOwner(d, c.address) }, false)) return true;
  }
  return false;
};

const freeSlug = async (db: Db, base: string): Promise<string> =>
  uniqueSlug(base, new Set((await db<{ slug: string }[]>`select slug from projects`).map((r) => r.slug)));

/** `<name>-<on-chain id>`: the URL of a project whose own name is someone else's page. */
const alternateSlug = (db: Db, name: string, onchainId: number) =>
  freeSlug(db, `${name.slice(0, 31 - String(onchainId).length).replace(/-+$/, '')}-${onchainId}`);

/** The page keeps its contracts under a new slug; each one moves only under the claim rule. */
const renamePage = async (db: Db, d: RegistryDeps, pageId: number, slug: string) => {
  const moved = await freeSlug(db, `${slug.slice(0, 21).replace(/-+$/, '')}-unclaimed`);
  await db`update projects set slug = ${moved} where id = ${pageId}`;
  d.log.info('pre-indexed page renamed for a registration with its slug', { slug, now: moved });
};

/**
 * The on-chain name gets the URL (owner decision 16 Dec), with one exception (22 Dec 2026 review): if
 * the name is a pre-indexed page's and the registrant deployed or owns none of that page's contracts,
 * the page keeps its URL and the registrant's project gets an alternate one. Otherwise any wallet
 * could take over a known project's link and badge by registering its name first.
 */
const onRegistered = async (d: RegistryDeps, e: Extract<RegistryEvent, { kind: 'registered' }>) => {
  const net = d.registry.network;
  const claimedHere = (h: SlugHolder) => h.claimed && h.registry_network === net;
  // When the project registered: its milestone clock starts then (never before the winners' date).
  const registeredAt = await blockTime(d, e.block);
  // Decided before the transaction: this can take RPC calls.
  const before = await slugHolder(d.sql, e.slug);
  const pageYields = before !== null && !claimedHere(before) && (await mayTakePage(d, before, e.owner));

  let slug = e.slug;
  await d.sql.begin(async (tx) => {
    const existing = await projectByOnchainId(tx, d, e.id);
    let projectId: number;
    if (existing) {
      projectId = existing.id;
      slug = existing.slug;
    } else {
      const holder = await slugHolder(tx, e.slug);
      if (holder && claimedHere(holder) && (holder.onchain_slug ?? e.slug) === e.slug) {
        // A different on-chain id for a slug claimed on this network: the registry was redeployed.
        d.log.warn('slug re-registered on this network; taking over', { slug: e.slug, onchain_id: e.id });
        projectId = holder.id;
        await tx`delete from project_claims where project_id = ${projectId}`;
      } else {
        if (holder && claimedHere(holder)) {
          // Another project uses this as its alternate URL; the name's on-chain owner comes first.
          const now = await alternateSlug(tx, holder.onchain_slug!, Number(holder.onchain_id));
          await tx`update projects set slug = ${now} where id = ${holder.id}`;
          d.log.info('alternate slug given up to its on-chain owner', { slug: e.slug, project_id: holder.id, now });
        } else if (holder && pageYields && holder.id === before?.id) {
          await renamePage(tx, d, holder.id, e.slug);
        } else if (holder) {
          slug = await alternateSlug(tx, e.slug, e.id);
          d.log.warn('registered name belongs to a pre-indexed page of other contracts; page kept', {
            name: e.slug,
            onchain_id: e.id,
            owner: e.owner,
            slug,
          });
        }
        const [ins] = await tx<{ id: number }[]>`insert into projects (slug, name) values (${slug}, ${slug}) returning id`;
        projectId = ins!.id;
      }
    }
    await tx`
      update projects set owner_address = ${e.owner}, onchain_project_id = ${e.id}, registry_network = ${net}, claimed = true,
        onchain_slug = ${e.slug}, registered_at = coalesce(registered_at, ${registeredAt ?? new Date()})
      where id = ${projectId}`;
    await applyMetadata(tx, projectId, slug, e.metadataURI);
  });
  d.log.info('project registered', { slug, onchain_id: e.id, owner: e.owner, network: net });
};

/** Projects checked per pass for getting their on-chain name back. */
const SLUG_RECONCILE_BATCH = 5;

/**
 * Gives a project on an alternate URL its on-chain name once it qualifies: the page that had the name
 * is gone, or its owner now deployed or owns one of that page's contracts (e.g. an owner() lookup
 * failed at registration, or the contracts moved over after an ownership proof).
 */
export const reconcileSlugs = async (d: RegistryDeps): Promise<void> => {
  const rows = await d.sql<{ id: number; slug: string; onchain_slug: string; owner_address: string }[]>`
    select id, slug, onchain_slug, owner_address from projects
    where claimed and registry_network = ${d.registry.network} and onchain_slug <> slug and owner_address is not null
    order by random() limit ${SLUG_RECONCILE_BATCH}`;
  for (const p of rows) {
    const holder = await slugHolder(d.sql, p.onchain_slug);
    if (holder && (holder.claimed || !(await mayTakePage(d, holder, p.owner_address)))) continue;
    await d.sql.begin(async (tx) => {
      if (holder) await renamePage(tx, d, holder.id, p.onchain_slug);
      await tx`update projects set slug = ${p.onchain_slug} where id = ${p.id}`;
    });
    d.log.info('project now has its on-chain name', { from: p.slug, slug: p.onchain_slug });
  }
};

/**
 * Projects claimed before registered_at existed (16 Dec): take the block of their first on-chain
 * contract listing (registerFull lists contracts in the same tx). Without one, the clock falls back
 * to the winners' date.
 */
export const fillRegisteredAt = async (d: RegistryDeps) => {
  const rows = await d.sql<{ id: number; block: string | null }[]>`
    select p.id, (select min(pc.block) from project_claims pc where pc.project_id = p.id)::text as block
    from projects p where p.claimed and p.registry_network = ${d.registry.network} and p.registered_at is null`;
  for (const r of rows) {
    if (r.block === null) continue;
    const at = await blockTime(d, Number(r.block));
    if (at) await d.sql`update projects set registered_at = ${at} where id = ${r.id} and registered_at is null`;
  }
};

/**
 * resolveClaim, with a failed lookup put off instead of thrown: the claim is on file
 * (project_claims), so resolvePendingClaims picks it up again.
 */
const tryClaim = async (d: RegistryDeps, projectId: number, contract: string): Promise<boolean> => {
  try {
    return await resolveClaim(d, projectId, contract);
  } catch (err) {
    if (isDbUnavailable(err)) throw err;
    d.log.warn('claim check failed; will retry', { contract, project_id: projectId, error: errorText(err) });
    await deferClaimCheck(d, projectId, contract);
    return false;
  }
};

const onContracts = async (d: RegistryDeps, e: Extract<RegistryEvent, { kind: 'contracts' }>): Promise<number> => {
  const p = await projectByOnchainId(d.sql, d, e.id);
  if (!p) return 0;
  if (e.contracts.length) {
    await d.sql`
      insert into project_claims ${d.sql(e.contracts.map((contract) => ({ project_id: p.id, contract, block: e.block, tx_hash: e.txHash })))}
      on conflict do nothing`;
  }
  let added = 0;
  for (const c of e.contracts) if (await tryClaim(d, p.id, c)) added++;
  return added;
};

const onMilestones = async (d: RegistryDeps, e: Extract<RegistryEvent, { kind: 'milestones' }>) => {
  const p = await projectByOnchainId(d.sql, d, e.id);
  if (!p) return;
  if (e.unknownSlots.length) d.log.warn('milestone slot with an unknown metric ignored', { onchain_id: e.id, slots: e.unknownSlots });
  if (e.badWindowSlots.length) d.log.warn('milestone slot with an out-of-range window ignored', { onchain_id: e.id, slots: e.badWindowSlots });
  await d.sql.begin(async (tx) => {
    const keep = e.milestones.map((m) => m.idx);
    await tx`delete from milestones where project_id = ${p.id} ${keep.length ? tx`and idx not in ${tx(keep)}` : tx``}`;
    for (const m of e.milestones) {
      // The registry keeps reachedAt only for an unchanged slot; mirror it.
      await tx`
        insert into milestones (project_id, idx, metric, op, target, window_days, reached_at, reached_tx)
        values (${p.id}, ${m.idx}, ${m.metric}, '>=', ${m.target}, ${m.windowDays},
                ${m.reachedAt ? new Date(m.reachedAt * 1000) : null}, null)
        on conflict (project_id, idx) do update set
          metric = excluded.metric, target = excluded.target, window_days = excluded.window_days,
          reached_at = excluded.reached_at,
          reached_tx = case when excluded.reached_at is null then null else milestones.reached_tx end`;
    }
  });
};

const handle = async (d: RegistryDeps, e: RegistryEvent): Promise<number> => {
  switch (e.kind) {
    case 'registered':
      await onRegistered(d, e);
      return 0;
    case 'contracts':
      return onContracts(d, e);
    case 'metadata': {
      const p = await projectByOnchainId(d.sql, d, e.id);
      if (!p) return 0;
      await d.sql.begin((tx) => applyMetadata(tx, p.id, p.slug, e.metadataURI));
      return 0;
    }
    case 'milestones':
      await onMilestones(d, e);
      return 0;
    case 'reached': {
      const p = await projectByOnchainId(d.sql, d, e.id);
      if (p) {
        await d.sql`
          update milestones set reached_at = ${new Date(e.at * 1000)}, reached_tx = ${e.txHash}
          where project_id = ${p.id} and idx = ${e.idx}`;
      }
      return 0;
    }
    case 'snapshot': {
      const p = await projectByOnchainId(d.sql, d, e.id);
      if (p) {
        const day = new Date(e.periodEnd * 1000).toISOString().slice(0, 10);
        await d.sql`
          update snapshots set tx_hash = ${e.txHash}
          where project_id = ${p.id} and period_end = ${day} and metrics_hash = ${e.metricsHash}`;
      }
      return 0;
    }
    case 'watched': {
      const p = await projectByOnchainId(d.sql, d, e.id);
      if (p) {
        await d.sql`
          insert into watches (project_id, address, watching, block, tx_hash)
          values (${p.id}, ${e.user}, ${e.on}, ${e.block}, ${e.txHash})
          on conflict (project_id, address) do update set watching = excluded.watching, block = excluded.block, tx_hash = excluded.tx_hash
          where watches.block <= excluded.block`;
      }
      return 0;
    }
    case 'owner': {
      const p = await projectByOnchainId(d.sql, d, e.id);
      if (p) await d.sql`update projects set owner_address = ${e.newOwner} where id = ${p.id}`;
      return 0;
    }
  }
};

/** Re-checks every claim whose contract another project holds (a proof or transfer may change it). */
export const resolvePendingClaims = async (d: RegistryDeps): Promise<number> => {
  const pending = await d.sql<{ project_id: number; contract: string }[]>`
    select pc.project_id, pc.contract from project_claims pc
    join projects p on p.id = pc.project_id and p.claimed and p.registry_network = ${d.registry.network}
    left join contracts c on c.address = pc.contract
    where c.project_id is distinct from pc.project_id
      and (c.address is not null or pc.next_check_at is null or pc.next_check_at <= now())`;
  let added = 0;
  for (const c of pending) if (await tryClaim(d, c.project_id, c.contract)) added++;
  return added;
};

/**
 * Claims recorded on another registry network no longer count (Day 9: testnet -> mainnet).
 * They become unclaimed pages again until re-registered on this network.
 */
export const releaseForeignClaims = async (d: RegistryDeps) => {
  const r = await d.sql`
    update projects set claimed = false
    where claimed and registry_network is distinct from ${d.registry.network}`;
  if (r.count) d.log.warn('claims from another registry network released', { count: r.count, network: d.registry.network });
};

/**
 * A claimed project tracks exactly the contracts it listed on-chain. Claiming a pre-indexed page
 * without some of its contracts releases those (they keep syncing, unassigned).
 */
export const detachUnlisted = async (d: RegistryDeps) => {
  const r = await d.sql`
    update contracts c set project_id = null
    from projects p
    where p.id = c.project_id and p.claimed and p.registry_network = ${d.registry.network}
      and not exists (select 1 from project_claims pc where pc.project_id = p.id and pc.contract = c.address)`;
  if (r.count) d.log.info('released contracts not listed by their claimed project', { count: r.count });
};

// ---------------------------------------------------------------- one pass

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/** Records an event that can't be stored, so it can be looked at and replayed. */
const parkEvent = async (d: RegistryDeps, e: RegistryEvent, err: unknown) => {
  const error = errorText(err);
  await d.sql`
    insert into registry_failed_events (network, registry, block, log_index, tx_hash, kind, onchain_id, error)
    values (${d.registry.network}, ${d.registry.address}, ${e.block}, ${e.logIndex}, ${e.txHash}, ${e.kind}, ${e.id}, ${error.replaceAll('\0', '')})
    on conflict (network, registry, block, log_index) do update set
      error = excluded.error, attempts = registry_failed_events.attempts + 1, last_seen = now()`;
  d.log.error('registry event skipped: could not be stored', { kind: e.kind, onchain_id: e.id, block: e.block, tx: e.txHash, error });
};

/** Runs one follow-up step; a failure is logged and doesn't stop the others. */
const step = async <T,>(d: RegistryDeps, name: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    d.log.error('registry follow-up failed', { step: name, error: errorText(err) });
    return fallback;
  }
};

export const syncRegistry = async (d: RegistryDeps): Promise<RegistryPassResult> => {
  const reg = d.registry;
  const head = Number(await d.client.getBlockNumber());
  const [cur] = await d.sql<{ last_block: string }[]>`
    select last_block::text from registry_cursor where network = ${reg.network} and registry = ${reg.address}`;
  const last = cur ? Number(cur.last_block) : reg.deployBlock - 1;
  let from = Math.max(reg.deployBlock, last - REORG_DEPTH_BLOCKS + 1);

  let events = 0;
  let failed = 0;
  let newContracts = 0;
  while (from <= head) {
    const to = Math.min(head, from + LOG_RANGE_BLOCKS - 1);
    // Raw request without `topics`: viem's getLogs always sends `topics: []`, which Blockscout's
    // eth-rpc (the testnet read fallback) rejects.
    const raw = await d.client.request({
      method: 'eth_getLogs',
      params: [{ address: reg.address as `0x${string}`, fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
    });
    const logs = raw.map((l) => formatLog(l));
    const parked = new Set(
      (
        await d.sql<{ block: string; log_index: number }[]>`
          select block::text, log_index from registry_failed_events
          where network = ${reg.network} and registry = ${reg.address} and block between ${from} and ${to}`
      ).map((r) => `${r.block}:${r.log_index}`),
    );
    for (const e of decodeRegistryLogs(logs)) {
      events++;
      try {
        newContracts += await handle(d, e);
      } catch (err) {
        // The database is away: stop here without moving the cursor, and read this range again.
        if (isDbUnavailable(err)) throw err;
        failed++;
        await parkEvent(d, e, err);
        continue;
      }
      if (parked.has(`${e.block}:${e.logIndex}`)) {
        await d.sql`
          delete from registry_failed_events
          where network = ${reg.network} and registry = ${reg.address} and block = ${e.block} and log_index = ${e.logIndex}`;
      }
    }
    await d.sql`
      insert into registry_cursor (network, registry, last_block) values (${reg.network}, ${reg.address}, ${to})
      on conflict (network, registry) do update set last_block = excluded.last_block, updated_at = now()`;
    from = to + 1;
  }
  newContracts += await step(d, 'pending claims', 0, () => resolvePendingClaims(d));
  await step(d, 'unlisted contracts', undefined, () => detachUnlisted(d));
  await step(d, 'registration dates', undefined, () => fillRegisteredAt(d));
  await step(d, 'owner refresh', undefined, () => refreshOwners(d));
  await step(d, 'on-chain names', undefined, () => reconcileSlugs(d));
  return { events, failed, newContracts, head };
};
