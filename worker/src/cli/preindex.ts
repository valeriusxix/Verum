/**
 * Pre-index every verified QIE mainnet contract as unclaimed pages (§9.1; one page per creator,
 * owner decision 27 Nov 2026). Safe to re-run: tracked contracts are skipped, and a new contract
 * from a creator who already has an unclaimed page joins that page.
 *
 *   pnpm --filter @verum/worker preindex [--dry-run]
 *
 * Explorer cost: the verified list (50 per page) plus 2 lookups per new contract (creator, tx
 * count), through the shared ≤ 3 req/s client. The worker then backfills each contract.
 */
import { KNOWN_SYSTEM_ADDRESSES, ORACLES, explorerAddressCountersSchema } from '@verum/shared';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createContext } from '../context';
import { groupByCreator, slugify, uniqueSlug, type VerifiedContract } from '../preindex';

const listSchema = z.looseObject({
  items: z.array(z.looseObject({ address: z.looseObject({ hash: z.string(), name: z.string().nullable().optional() }) })),
  next_page_params: z.record(z.string(), z.unknown()).nullable(),
});

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });

const main = async () => {
  const { sql, api } = createContext();
  const skip = new Set([...KNOWN_SYSTEM_ADDRESSES, ...Object.values(ORACLES)].map((a) => a.toLowerCase()));
  try {
    // 1. every verified contract
    const listed: { address: string; name: string | null }[] = [];
    let params: Record<string, unknown> | null = {};
    for (let page = 0; params && page < 100; page++) {
      const query = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res: z.infer<typeof listSchema> = await api.client.v2('smart-contracts', listSchema, query);
      for (const it of res.items) listed.push({ address: it.address.hash.toLowerCase(), name: it.address.name ?? null });
      params = res.next_page_params;
    }
    const tracked = new Set((await sql<{ address: string }[]>`select address from contracts`).map((r) => r.address));
    const fresh = listed.filter((c) => !tracked.has(c.address) && !skip.has(c.address));
    console.log(`verified: ${listed.length} · already tracked: ${listed.length - fresh.length - listed.filter((c) => skip.has(c.address)).length} · system/oracle skipped: ${listed.filter((c) => skip.has(c.address)).length} · new: ${fresh.length}`);

    // 2. creator + tx count per new contract
    const enriched: VerifiedContract[] = [];
    for (const [i, c] of fresh.entries()) {
      const info = await api.address(c.address);
      if (!info.is_contract) continue;
      const counters = await api.client.v2(`addresses/${c.address}/counters`, explorerAddressCountersSchema).catch(() => null);
      // A proxy is named after its implementation (ERC1967Proxy -> the contract behind it).
      const impl = (info.implementations as { name?: string | null }[] | undefined)?.find((x) => x?.name)?.name ?? null;
      enriched.push({
        address: c.address,
        name: impl ?? info.name ?? c.name,
        creator: info.creator_address_hash?.toLowerCase() ?? null,
        txCount: counters ? Number(counters.transactions_count) : 0,
      });
      if ((i + 1) % 25 === 0) console.log(`  looked up ${i + 1}/${fresh.length}`);
    }

    // 3. pages: join an existing unclaimed page of the same creator, else a new one
    const groups = groupByCreator(enriched);
    const existing = await sql<{ creator: string; project_id: number; slug: string }[]>`
      select distinct on (c.creator_address) c.creator_address as creator, p.id as project_id, p.slug
      from contracts c join projects p on p.id = c.project_id
      where c.creator_address is not null and not p.claimed
      order by c.creator_address, p.id`;
    const byCreator = new Map(existing.map((e) => [e.creator, e]));
    const taken = new Set((await sql<{ slug: string }[]>`select slug from projects`).map((r) => r.slug));

    let pages = 0;
    let added = 0;
    for (const g of groups) {
      const join = g.creator ? byCreator.get(g.creator) : undefined;
      const slug = join?.slug ?? uniqueSlug(slugify(g.name), taken);
      taken.add(slug);
      console.log(`${join ? 'join' : 'new '} /p/${slug} (${g.name}): ${g.contracts.map((c) => `${c.name ?? c.address.slice(0, 10)} [${c.txCount}]`).join(', ')}`);
      if (values['dry-run']) continue;
      await sql.begin(async (tx) => {
        let projectId = join?.project_id;
        if (projectId === undefined) {
          const [p] = await tx<{ id: number }[]>`insert into projects (slug, name) values (${slug}, ${g.name}) returning id`;
          projectId = p!.id;
          pages++;
        }
        for (const c of g.contracts) {
          await tx`
            insert into contracts (address, project_id, label, creator_address, verified)
            values (${c.address}, ${projectId}, ${c.name}, ${c.creator}, true)
            on conflict (address) do nothing`;
          await tx`insert into sync_progress (contract) values (${c.address}) on conflict do nothing`;
          added++;
        }
      });
    }
    console.log(values['dry-run'] ? `dry run: ${groups.length} pages planned` : `done: ${pages} new pages, ${added} contracts queued for backfill`);
  } finally {
    await sql.end({ timeout: 5 });
  }
};

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
