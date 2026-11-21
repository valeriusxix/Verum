/**
 * Top methods (§7.6.7): show the decoded name when a project contract has a verified ABI on the
 * explorer, else the raw selector. ABIs are read straight from the explorer (CORS is open, §4.2).
 */
import { useQuery } from '@tanstack/react-query';
import { toFunctionSelector, type AbiFunction } from 'viem';
import { EXPLORER_API_V2 } from './env';

const abiSelectors = async (address: string, signal?: AbortSignal): Promise<Record<string, string>> => {
  const res = await fetch(`${EXPLORER_API_V2}/smart-contracts/${address}`, { signal });
  if (!res.ok) return {};
  const body = (await res.json()) as { abi?: unknown };
  if (!Array.isArray(body.abi)) return {};
  const out: Record<string, string> = {};
  for (const item of body.abi as { type?: string }[]) {
    if (item.type !== 'function') continue;
    try {
      out[toFunctionSelector(item as AbiFunction)] = (item as AbiFunction).name;
    } catch {
      /* malformed ABI item */
    }
  }
  return out;
};

/** selector -> function name, merged over the project's verified contracts. */
export const useMethodNames = (verifiedAddresses: string[]) =>
  useQuery({
    queryKey: ['abi-selectors', ...verifiedAddresses],
    enabled: verifiedAddresses.length > 0,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const maps = await Promise.all(verifiedAddresses.map((a) => abiSelectors(a, signal).catch(() => ({}))));
      return Object.assign({}, ...maps) as Record<string, string>;
    },
  });

export const methodLabel = (selector: string, names: Record<string, string> | undefined) => {
  if (selector === '0x' || selector === '') return { name: 'plain transfer', decoded: true };
  const n = names?.[selector.toLowerCase()];
  return n ? { name: n, decoded: true } : { name: selector, decoded: false };
};
