/**
 * Typed client for the public API (§8). The dashboard only shows numbers the API (Postgres) returns;
 * it never recomputes metrics (§12).
 */
import type {
  ApiEnvelope,
  ChainActivityDto,
  SealFeedItem,
  ChainPulseDto,
  CohortDto,
  ContractLookupDto,
  OwnershipMessageDto,
  OwnershipProofDto,
  OwnershipProofInput,
  DailyMetricDto,
  FlagDto,
  MilestonesDto,
  ProjectDto,
  ProjectListItem,
  ProjectsPage,
  SnapshotDto,
  SnapshotListItem,
  SyncDto,
  WalletFlag,
} from '@verum/shared';
import { API_URL } from './env';

export type MetricRange = '7d' | '30d' | '90d' | 'all';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const request = async <T>(path: string, init: RequestInit = {}): Promise<ApiEnvelope<T>> => {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers: { accept: 'application/json', ...init.headers } });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiRequestError(0, 'network', 'The Verum API is unreachable. Check your connection and try again.');
  }
  if (!res.ok) {
    let code = 'http';
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiRequestError(res.status, code, message);
  }
  return (await res.json()) as ApiEnvelope<T>;
};

const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal });

const enc = encodeURIComponent;

/** Every page of the leaderboard (100 per request, opaque cursor). */
const allProjects = async (signal?: AbortSignal): Promise<ProjectListItem[]> => {
  const out: ProjectListItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const q: string = `/v1/projects?limit=100${cursor ? `&cursor=${enc(cursor)}` : ''}`;
    const page: ApiEnvelope<ProjectsPage> = await get<ProjectsPage>(q, signal);
    out.push(...page.data.items);
    cursor = page.data.next_cursor;
    if (!cursor) break;
  }
  return out;
};

export const api = {
  allProjects,
  project: (slug: string, signal?: AbortSignal) => get<ProjectDto>(`/v1/projects/${enc(slug)}`, signal),
  metrics: (slug: string, range: MetricRange, signal?: AbortSignal) =>
    get<DailyMetricDto[]>(`/v1/projects/${enc(slug)}/metrics?range=${range}`, signal),
  cohorts: (slug: string, signal?: AbortSignal) => get<CohortDto[]>(`/v1/projects/${enc(slug)}/cohorts`, signal),
  /** The first `limit` wallets with this flag (`meta.next_cursor` if there are more). */
  flags: (slug: string, flag: WalletFlag, limit: number, signal?: AbortSignal) =>
    get<FlagDto[]>(`/v1/projects/${enc(slug)}/flags?flag=${flag}&limit=${limit}`, signal),
  milestones: (slug: string, signal?: AbortSignal) => get<MilestonesDto>(`/v1/projects/${enc(slug)}/milestones`, signal),
  snapshots: (slug: string, signal?: AbortSignal) => get<SnapshotListItem[]>(`/v1/projects/${enc(slug)}/snapshots`, signal),
  snapshot: (slug: string, date: string, signal?: AbortSignal) =>
    get<SnapshotDto>(`/v1/projects/${enc(slug)}/snapshots/${enc(date)}`, signal),
  sync: (slug: string, signal?: AbortSignal) => get<SyncDto>(`/v1/projects/${enc(slug)}/sync`, signal),
  pulse: (signal?: AbortSignal) => get<ChainPulseDto>('/v1/chain/pulse', signal),
  activity: (signal?: AbortSignal) => get<ChainActivityDto>('/v1/chain/activity', signal),
  latestSeals: (limit = 12, signal?: AbortSignal) => get<SealFeedItem[]>(`/v1/seals/latest?limit=${limit}`, signal),
  contract: (address: string, signal?: AbortSignal) => get<ContractLookupDto>(`/v1/contracts/${enc(address)}`, signal),
  ownershipMessage: (slug: string, contract: string, signal?: AbortSignal) =>
    get<OwnershipMessageDto>(`/v1/projects/${enc(slug)}/ownership-message?contract=${enc(contract)}`, signal),
  submitOwnershipProof: (input: OwnershipProofInput) =>
    request<OwnershipProofDto>('/v1/ownership-proofs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
};
