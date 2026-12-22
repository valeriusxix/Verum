/** TanStack Query hooks: stale-while-revalidate, 60 s (§7.2), matching the API's cache. */
import { QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query';
import { WALLET_FLAGS, type WalletFlag } from '@verum/shared';
import { ApiRequestError, api, type MetricRange } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      // A 4xx won't change on retry.
      retry: (count, err) => !(err instanceof ApiRequestError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: ({ signal }) => api.allProjects(signal) });

/** `awaitingClaim`: just registered; poll every 5 s until the registry listener has the claim. */
export const useProject = (slug: string, awaitingClaim = false, enabled = true) =>
  useQuery({
    queryKey: ['project', slug],
    queryFn: ({ signal }) => api.project(slug, signal),
    enabled: enabled && slug !== '',
    refetchInterval: (q) => (awaitingClaim && !q.state.data?.data.claimed ? 5_000 : false),
  });

export const useMetrics = (slug: string, range: MetricRange, enabled = true) =>
  useQuery({
    queryKey: ['metrics', slug, range],
    queryFn: ({ signal }) => api.metrics(slug, range, signal),
    placeholderData: keepPreviousData,
    enabled,
  });

export const useCohorts = (slug: string) =>
  useQuery({ queryKey: ['cohorts', slug], queryFn: ({ signal }) => api.cohorts(slug, signal) });

export const useFlags = (slug: string, flag: WalletFlag, limit: number) =>
  useQuery({ queryKey: ['flags', slug, flag, limit], queryFn: ({ signal }) => api.flags(slug, flag, limit, signal) });

/** One flagged wallet per flag type, for the landing example. */
export const useFlagExamples = (slug: string, enabled: boolean) =>
  useQuery({
    queryKey: ['flag-examples', slug],
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(WALLET_FLAGS.map((f) => api.flags(slug, f, 1, signal)));
      return pages.flatMap((p) => p.data.slice(0, 1));
    },
    enabled,
  });

export const useMilestones = (slug: string) =>
  useQuery({ queryKey: ['milestones', slug], queryFn: ({ signal }) => api.milestones(slug, signal) });

export const useSnapshots = (slug: string, enabled = true) =>
  useQuery({ queryKey: ['snapshots', slug], queryFn: ({ signal }) => api.snapshots(slug, signal), enabled: enabled && slug !== '' });

/** Polls every 5 s while a backfill runs (the API caches /sync for 5 s). */
export const useSync = (slug: string, enabled: boolean) =>
  useQuery({
    queryKey: ['sync', slug],
    queryFn: ({ signal }) => api.sync(slug, signal),
    enabled,
    refetchInterval: (q) => (q.state.data?.data.status === 'synced' ? false : 5_000),
  });

/** Newest on-chain Seals across projects (landing + the scene's Seal pulse). */
export const useLatestSeals = (limit = 6) =>
  useQuery({ queryKey: ['seals-latest', limit], queryFn: ({ signal }) => api.latestSeals(limit, signal), refetchInterval: 60_000 });

export const usePulse = () =>
  useQuery({ queryKey: ['pulse'], queryFn: ({ signal }) => api.pulse(signal), refetchInterval: 60_000 });
