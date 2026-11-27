/**
 * Pre-indexing (§9.1, owner decision 27 Nov 2026): every verified mainnet contract becomes part of
 * an UNCLAIMED page, one page per creator address, named after that creator's busiest verified
 * contract. Pure helpers here; the explorer + database side is in cli/preindex.ts.
 *
 *  - A contract with no known creator (factory-made) gets its own page.
 *  - Known system/oracle contracts (§4.5, QIE Oracles) are infrastructure, not projects: skipped.
 *  - Slugs: the name lowercased, non [a-z0-9] -> '-', 3–32 chars; '-2', '-3'… on a collision.
 */
import { SLUG_PATTERN } from '@verum/shared';

export interface VerifiedContract {
  address: string; // lowercase
  name: string | null;
  creator: string | null; // lowercase
  txCount: number;
}

export interface PageGroup {
  /** Grouping key: the creator, or `contract:<address>` when unknown. */
  key: string;
  creator: string | null;
  name: string;
  contracts: VerifiedContract[];
}

/**
 * Names that say nothing about the project (wrapped coins, test tokens, proxies, libraries). A page
 * is named after its busiest contract with a real name; a generic name is the last resort.
 */
const GENERIC_NAME = /^(w(eth|bnb|qie|usdc|usdt)|wrappednative|simpleerc20|mockerc20|erc20|token|erc1967proxy|transparentupgradeableproxy|proxy|multicall\d*|timelockcontroller|createcall|multisend(callonly)?|signmessagelib|simulatetxaccessor|compatibilityfallbackhandler)$/i;
export const isGenericName = (name: string | null) => !name || GENERIC_NAME.test(name.trim());

export const slugify = (name: string): string => {
  let s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  if (s.length < 3) s = `${s || 'contract'}-qie`.slice(0, 32);
  return s;
};

/** First free slug: base, base-2, base-3… (kept ≤ 32 chars). */
export const uniqueSlug = (base: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(base) && SLUG_PATTERN.test(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const s = `${base.slice(0, 32 - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!taken.has(s)) return s;
  }
};

/** Groups by creator; the busiest contract names the page. Deterministic order. */
export const groupByCreator = (contracts: readonly VerifiedContract[]): PageGroup[] => {
  const groups = new Map<string, VerifiedContract[]>();
  for (const c of contracts) {
    const key = c.creator ?? `contract:${c.address}`;
    const g = groups.get(key);
    if (g) g.push(c);
    else groups.set(key, [c]);
  }
  return [...groups.entries()]
    .map(([key, cs]) => {
      const sorted = [...cs].sort((a, b) => b.txCount - a.txCount || a.address.localeCompare(b.address));
      const top = sorted.find((c) => !isGenericName(c.name)) ?? sorted[0]!;
      return {
        key,
        creator: key.startsWith('contract:') ? null : key,
        name: top.name?.trim() || `Contract ${top.address.slice(0, 8)}`,
        contracts: sorted,
      };
    })
    .sort((a, b) => b.contracts[0]!.txCount - a.contracts[0]!.txCount || a.key.localeCompare(b.key));
};
