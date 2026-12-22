/**
 * `/register` and `/claim/:slug` (§7.6). One page, no wizard:
 *   connect QIE Wallet → slug + name + track + links → contracts (checked live: is_contract, creator,
 *   ✓ if creator = connected wallet) → optional team wallets → three milestones (presets) → review →
 *   ONE tx (`registerFull`) → redirect to the dashboard, which shows the backfill progress (/sync).
 *
 * Registrations go to the registry on REGISTRY.network (testnet until the Day 9 mainnet deploy,
 * owner decision 21 Nov); contract checks always use the MAINNET explorer, because Verum indexes
 * mainnet. `/claim/:slug` prefills from the pre-indexed page; the unclaimed page yields (owner
 * decision 21 Nov).
 */
import {
  CLAIM_RANK,
  MAX_CONTRACTS_PER_PROJECT,
  MAX_MILESTONES,
  MAX_MILESTONE_WINDOW_DAYS,
  MILESTONE_METRICS,
  MILESTONE_PRESETS,
  QIE_TESTNET_FAUCET,
  QIE_WALLET_NAME,
  claimRank,
  encodeMetadataURI,
  explorerAddressSchema,
  normalizeQieAddress,
  projectMetadataSchema,
  slugSchema,
  toMilestoneArgs,
  qie,
  qualifiesForContract,
  safeHttpUrl,
  verumRegistryAbi,
  type MilestoneInput,
  type MilestoneMetric,
  type ProjectDto,
} from '@verum/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BaseError, ContractFunctionRevertedError, keccak256, toBytes, type Hex } from 'viem';
import { useAccount } from 'wagmi';
import { readContract, simulateContract, waitForTransactionReceipt, writeContract } from 'wagmi/actions';
import { Address, ErrorNote, Rule, Skeleton, TxLink } from '../components/bits';
import { ApiRequestError, api } from '../lib/api';
import { EXPLORER_API_V2, REGISTRY } from '../lib/env';
import { MILESTONE_LABEL, fmtInt, fmtPct, fmtUsd } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useProject } from '../lib/queries';
import { ensureChain, wagmiConfig, walletErrorMessage } from '../wallet/config';
import { ConnectPanel, WalletProvider } from '../wallet/Wallet';
import s from './Register.module.css';

type RegistryChainId = (typeof wagmiConfig.chains)[number]['id'];
const MAX_TEAM_WALLETS = 20;

// ---------------------------------------------------------------- live checks

interface ContractInfo {
  isContract: boolean;
  creator: string | null;
  name: string | null;
  verified: boolean | null;
}

/** Mainnet explorer (CORS open). A never-seen address is a 404: no code there. */
const fetchContractInfo = async (address: string, signal: AbortSignal): Promise<ContractInfo> => {
  const res = await fetch(`${EXPLORER_API_V2}/addresses/${address}`, { signal });
  if (res.status === 404) return { isContract: false, creator: null, name: null, verified: null };
  if (!res.ok) throw new Error(`explorer ${res.status}`);
  const p = explorerAddressSchema.safeParse(await res.json());
  if (!p.success) throw new Error('unexpected explorer response');
  return {
    isContract: p.data.is_contract,
    creator: p.data.creator_address_hash?.toLowerCase() ?? null,
    name: p.data.name,
    verified: p.data.is_verified,
  };
};

const useContractInfo = (address: string | null) =>
  useQuery({
    queryKey: ['explorer-address', address],
    queryFn: ({ signal }) => fetchContractInfo(address!, signal),
    enabled: address !== null,
    staleTime: 5 * 60_000,
  });

const useContractHolder = (address: string | null) =>
  useQuery({
    queryKey: ['contract', address],
    queryFn: ({ signal }) => api.contract(address!, signal),
    enabled: address !== null,
  });

const ownerAbi = [{ type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] }] as const;

/** A contract's current on-chain `owner()` on QIE mainnet (lowercase), or null if it has none. */
const readContractOwner = async (address: string): Promise<string | null> => {
  try {
    const o = await readContract(wagmiConfig, { chainId: qie.id, address: address as Hex, abi: ownerAbi, functionName: 'owner' });
    return /^0x0{40}$/i.test(o) ? null : o.toLowerCase();
  } catch {
    return null;
  }
};

const useContractOwner = (address: string | null) =>
  useQuery({
    queryKey: ['onchain-owner', address],
    queryFn: () => readContractOwner(address!),
    enabled: address !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });

/**
 * Can `me` take this pre-indexed page (claim rule, owner decision 16 Dec)? True if `me` deployed,
 * or is the on-chain owner of, at least one of its contracts. Null while unknown. The worker applies
 * the same test (`mayTakePage`): without it the page keeps its URL and the new project gets another.
 */
const usePageClaimable = (page: ProjectDto | null | undefined, me: string | null) =>
  useQuery({
    queryKey: ['page-claimable', page?.slug, me, page?.contracts.map((c) => c.address).join(',')],
    enabled: Boolean(page) && me !== null,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      if (page!.contracts.length === 0) return true;
      for (const c of page!.contracts) {
        if (qualifiesForContract(me, { creator: c.creator_address }, false)) return true;
        if (qualifiesForContract(me, { creator: null, onchainOwner: await readContractOwner(c.address) }, false)) return true;
      }
      return false;
    },
  });

/** On-chain slug check: `slugToId(keccak256(slug))` on the registry. Null = couldn't read (RPC). */
const useSlugOnchain = (slug: string | null) =>
  useQuery({
    queryKey: ['slug-onchain', REGISTRY?.address, slug],
    queryFn: async () => {
      if (!REGISTRY || !slug) return null;
      try {
        const id = await readContract(wagmiConfig, {
          chainId: REGISTRY.chainId as RegistryChainId,
          address: REGISTRY.address,
          abi: verumRegistryAbi,
          functionName: 'slugToId',
          args: [keccak256(toBytes(slug))],
        });
        return Number(id);
      } catch {
        return null;
      }
    },
    enabled: slug !== null && REGISTRY !== null,
    retry: false,
    staleTime: 30_000,
  });

const useSlugInVerum = (slug: string | null) =>
  useQuery({
    queryKey: ['project-lookup', slug],
    queryFn: async ({ signal }) => {
      try {
        return await api.project(slug!, signal);
      } catch (e) {
        if (e instanceof ApiRequestError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: slug !== null,
  });

// ---------------------------------------------------------------- small pieces

const Step = ({ n, title, children, aside }: { n: number; title: string; children: ReactNode; aside?: ReactNode }) => (
  <li className={`${s.step} panel`}>
    <div className={s.stepHead}>
      <span className={`${s.stepNo} mono`}>{String(n).padStart(2, '0')}</span>
      <h2 className={s.h2}>{title}</h2>
      {aside && <span className={s.stepAside}>{aside}</span>}
    </div>
    <div className={s.stepBody}>{children}</div>
  </li>
);

const Field = ({
  label,
  hint,
  error,
  children,
  id,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  id: string;
}) => (
  <div className={s.field}>
    <label htmlFor={id} className={s.label}>
      {label}
    </label>
    {children}
    {error ? (
      <div className={`${s.msg} noise`} role="alert">
        {error}
      </div>
    ) : hint ? (
      <div className={`${s.msg} muted`}>{hint}</div>
    ) : null}
  </div>
);

const parseAddress = (raw: string): string | null => (raw.trim() ? normalizeQieAddress(raw.trim()) : null);

// ---------------------------------------------------------------- contracts

interface Row {
  key: number;
  value: string;
}

type ContractVerdict = 'ok' | 'warn' | 'block' | 'checking';

/** One contract row's result: can it be sent, and will it count for this wallet's project? */
interface RowCheck {
  verdict: ContractVerdict;
  /** The connected wallet deployed it or is its on-chain owner, so it counts for the project. */
  mine: boolean;
}

const ContractRow = ({
  row,
  duplicate,
  me,
  claimSlug,
  onChange,
  onRemove,
  onVerdict,
  removable,
}: {
  row: Row;
  duplicate: boolean;
  me: string | null;
  claimSlug: string | null;
  onChange: (v: string) => void;
  onRemove: () => void;
  onVerdict: (v: RowCheck) => void;
  removable: boolean;
}) => {
  const id = useId();
  const address = parseAddress(row.value);
  const info = useContractInfo(address);
  const holder = useContractHolder(address);
  const ownerQ = useContractOwner(address !== null && info.data?.isContract ? address : null);
  const held = holder.data?.data.project ?? null;
  const heldPage = useSlugInVerum(held ? held.slug : null);

  let verdict: ContractVerdict = 'checking';
  let mine = false;
  let msg: ReactNode = null;
  if (!row.value.trim()) {
    verdict = 'block';
  } else if (!address) {
    verdict = 'block';
    msg = <span className="noise">Not a 0x… or qie1… address.</span>;
  } else if (duplicate) {
    verdict = 'block';
    msg = <span className="noise">Listed twice.</span>;
  } else if (info.isError) {
    verdict = 'warn';
    msg = <span className="muted">Couldn’t reach the explorer to check it. The worker checks it again after you register.</span>;
  } else if (info.data && !info.data.isContract) {
    verdict = 'block';
    msg = <span className="noise">No contract at this address on QIE mainnet.</span>;
  } else if (info.data && !ownerQ.isPending && !holder.isPending) {
    const d = info.data;
    const onchainOwner = ownerQ.data ?? null;
    const deployed = me !== null && d.creator === me;
    const owns = me !== null && onchainOwner === me;
    mine = deployed || owns;
    verdict = 'ok';
    msg = (
      <>
        <span>{d.name ?? 'Contract'}</span>
        {d.verified ? <span className="chip">verified</span> : <span className="muted">unverified source</span>}
        {d.creator ? (
          <span className={deployed ? 'verum' : 'muted'}>
            deployer <Address address={d.creator} link /> {deployed ? '✓ your wallet' : ''}
          </span>
        ) : (
          <span className="muted">deployer unknown (factory-made)</span>
        )}
        {onchainOwner && (
          <span className={owns ? 'verum' : 'muted'}>
            owner() <Address address={onchainOwner} link /> {owns ? '✓ your wallet' : ''}
          </span>
        )}
      </>
    );
    const whoCan = (
      <>
        Only its deployer{d.creator ? <> (<Address address={d.creator} />)</> : null}
        {onchainOwner ? <> or its on-chain owner (<Address address={onchainOwner} />)</> : null} can move it into a project. If the
        deployer handed the contract to your team, register first; then the deployer presses “Sign as creator” on your dashboard and it
        moves to you.
      </>
    );
    if (held && heldPage.data !== undefined) {
      const holderName = <Link to={`/p/${held.slug}`}>{held.name}</Link>;
      const holderKind = heldPage.data?.data.claimed ? 'the claimed project' : held.slug === claimSlug ? 'this pre-indexed page' : 'the pre-indexed page';
      const other = heldPage.data?.data.claimed ? heldPage.data.data : null;
      // Another claimed project: the stronger claim holds the contract (same rule as the worker).
      const chain = { creator: d.creator, onchainOwner };
      const otherProof =
        other?.contracts.find((c) => c.address === address)?.ownership === 'owner_verified' && !qualifiesForContract(other.owner_address, chain, false);
      const otherRank = other ? claimRank(other.owner_address, chain, otherProof) : CLAIM_RANK.none;
      if (mine && claimRank(me, chain, false) > otherRank) {
        msg = (
          <>
            {msg}
            <span className={`${s.note} verum`}>
              On {holderKind} {holderName}; it moves to your project because this wallet {deployed ? 'deployed it' : 'is its on-chain owner'}.
            </span>
          </>
        );
      } else {
        verdict = 'warn';
        msg = (
          <>
            {msg}
            <span className={`${s.note} noise`}>
              Stays on {holderKind} {holderName}:{' '}
              {mine ? (
                'that project has at least as strong a claim (its wallet is the contract’s current owner, or the deployer signed for it).'
              ) : (
                <>this wallet didn’t deploy it and isn’t its on-chain owner. {whoCan}</>
              )}
            </span>
          </>
        );
      }
    } else if (!held && me !== null && !mine && d.creator) {
      msg = (
        <>
          {msg}
          <span className={s.note}>
            Not your connected wallet: it shows as an “unverified claim” until the deployer signs a proof on your dashboard, or this wallet
            becomes its on-chain owner.
          </span>
        </>
      );
    }
  }

  useEffect(() => onVerdict({ verdict, mine }), [verdict, mine, onVerdict]);

  return (
    <div className={s.listRow}>
      <div className={s.listInput}>
        <label htmlFor={id} className="visually-hidden">
          Contract address
        </label>
        <input
          id={id}
          className="input mono"
          value={row.value}
          placeholder="0x… or qie1…"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
        {removable && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove} aria-label="Remove contract">
            Remove
          </button>
        )}
      </div>
      <div className={s.check} aria-live="polite">
        {address && info.isLoading ? <span className="muted">Checking on the explorer…</span> : msg}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- milestones

interface Slot {
  choice: string; // 'none' | 'custom' | preset index
  metric: MilestoneMetric;
  target: string;
  window: string;
}

const presetSlot = (i: number): Slot => {
  const p = MILESTONE_PRESETS[i]!;
  return { choice: String(i), metric: p.metric, target: String(p.metric === 'd7_retention' ? p.target * 100 : p.target), window: String(p.window_days) };
};
// Defaults after the hackathon examples: users, transactions, retention.
const DEFAULT_SLOTS: Slot[] = [presetSlot(0), presetSlot(1), presetSlot(4)];

const slotInput = (sl: Slot): MilestoneInput | 'none' | string => {
  if (sl.choice === 'none') return 'none';
  const t = Number(sl.target);
  const w = Number(sl.window);
  if (!sl.target.trim() || !Number.isFinite(t) || t <= 0) return 'Target must be a positive number.';
  if (sl.metric === 'd7_retention' && t > 100) return 'D7 retention is a percentage (0–100).';
  // The registry stores D7 in basis points (0.01%): anything smaller rounds to 0, which it rejects.
  if (sl.metric === 'd7_retention' && Math.round(t * 100) < 1) return 'D7 retention target must be at least 0.01%.';
  if (sl.metric !== 'd7_retention' && !Number.isInteger(t)) return 'Target must be a whole number.';
  if (!Number.isInteger(w) || w < 1 || w > MAX_MILESTONE_WINDOW_DAYS) return `Window must be 1–${MAX_MILESTONE_WINDOW_DAYS} days.`;
  return { metric: sl.metric, target: sl.metric === 'd7_retention' ? t / 100 : t, window_days: w };
};

const fmtTarget = (m: MilestoneInput) =>
  m.metric === 'd7_retention' ? fmtPct(m.target, 0) : m.metric === 'usd_volume_30d' ? fmtUsd(String(m.target)) : fmtInt(m.target);

const MilestoneSlot = ({ i, slot, onChange }: { i: number; slot: Slot; onChange: (s: Slot) => void }) => {
  const id = useId();
  const parsed = slotInput(slot);
  return (
    <div className={s.slot}>
      <Field id={`${id}-c`} label={`Milestone ${i + 1}`} error={typeof parsed === 'string' && parsed !== 'none' ? parsed : null}>
        <select
          id={`${id}-c`}
          className="input"
          value={slot.choice}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'none' || v === 'custom') onChange({ ...slot, choice: v });
            else onChange(presetSlot(Number(v)));
          }}
        >
          {MILESTONE_PRESETS.map((p, k) => (
            <option key={p.label} value={k}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom…</option>
          <option value="none">No milestone</option>
        </select>
      </Field>
      {slot.choice === 'custom' && (
        <div className={s.slotCustom}>
          <Field id={`${id}-m`} label="Metric">
            <select id={`${id}-m`} className="input" value={slot.metric} onChange={(e) => onChange({ ...slot, metric: e.target.value as MilestoneMetric })}>
              {MILESTONE_METRICS.map((m) => (
                <option key={m} value={m}>
                  {MILESTONE_LABEL[m]}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`${id}-t`} label={slot.metric === 'd7_retention' ? 'Target (%)' : slot.metric === 'usd_volume_30d' ? 'Target (USD)' : 'Target'}>
            <input id={`${id}-t`} className="input num" inputMode="decimal" value={slot.target} onChange={(e) => onChange({ ...slot, target: e.target.value })} />
          </Field>
          <Field id={`${id}-w`} label="Window (days)">
            <input id={`${id}-w`} className="input num" inputMode="numeric" value={slot.window} onChange={(e) => onChange({ ...slot, window: e.target.value })} />
          </Field>
        </div>
      )}
      {typeof parsed === 'object' && slot.choice !== 'custom' && (
        <div className={`${s.msg} muted`}>
          {MILESTONE_LABEL[parsed.metric]} ≥ {fmtTarget(parsed)} within {parsed.window_days} days
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------- the form

type Phase =
  | { k: 'idle' }
  | { k: 'switching' }
  | { k: 'signing' }
  | { k: 'pending'; hash: Hex }
  | { k: 'error'; message: string; hash?: Hex };

let rowKey = 0;
const newRow = (value = ''): Row => ({ key: ++rowKey, value });

const RegisterForm = ({ claim }: { claim: ProjectDto | null }) => {
  const navigate = useNavigate();
  const account = useAccount();
  const me = account.address?.toLowerCase() ?? null;
  const ids = { slug: useId(), name: useId(), track: useId(), repo: useId(), site: useId(), logo: useId() };

  const [slug, setSlug] = useState(claim?.slug ?? '');
  const [name, setName] = useState(claim?.name ?? '');
  const [track, setTrack] = useState(claim?.track ? String(claim.track) : '');
  // Prefilled links are only kept if they are http(s) (anything else would just block the form).
  const [repo, setRepo] = useState(safeHttpUrl(claim?.repo) ?? '');
  const [site, setSite] = useState(safeHttpUrl(claim?.website) ?? '');
  const [logo, setLogo] = useState(safeHttpUrl(claim?.logo_url) ?? '');
  const [contracts, setContracts] = useState<Row[]>(() =>
    claim && claim.contracts.length ? claim.contracts.map((c) => newRow(c.address)) : [newRow()],
  );
  const [team, setTeam] = useState<Row[]>(() => (claim?.team_wallets ?? []).map((a) => newRow(a)));
  const [slots, setSlots] = useState<Slot[]>(DEFAULT_SLOTS);
  const [verdicts, setVerdicts] = useState<Record<number, RowCheck>>({});
  const [phase, setPhase] = useState<Phase>({ k: 'idle' });

  // ---- slug
  const slugOk = slugSchema.safeParse(slug).success;
  const slugQ = slugOk && !claim ? slug : null;
  const onchain = useSlugOnchain(slugOk ? slug : null);
  const inVerum = useSlugInVerum(slugQ);
  const preindexed = inVerum.data && !inVerum.data.data.claimed ? inVerum.data.data : null;
  const pageClaimable = usePageClaimable(claim ?? preindexed, me);
  let slugError: string | null = null;
  let slugHint: ReactNode = 'Lowercase letters, digits and dashes, 3–32 chars. Your page: /p/<slug>. It can’t be changed later.';
  if (slug && !slugOk) slugError = 'Use 3–32 characters: a–z, 0–9 and -.';
  else if (slugOk && onchain.data) slugError = `“${slug}” is already registered on the ${REGISTRY?.network} registry (project #${onchain.data}).`;
  else if (slugOk && !claim && inVerum.data?.data.claimed) slugError = `“${slug}” is already claimed.`;
  else if (slugOk && !claim && preindexed && pageClaimable.data === false) {
    slugError =
      `“${slug}” is the name of the pre-indexed page “${preindexed.name}”. Only a wallet that deployed one of its contracts, or is ` +
      'its on-chain owner, can take this name. Connect that wallet, or pick another slug.';
  } else if (slugOk && !claim && preindexed) {
    slugHint = (
      <>
        Verum already has a pre-indexed page at this slug. Registering it claims that page:{' '}
        <Link to={`/claim/${slug}`}>open it as a claim</Link> to prefill its contracts.
        {me === null ? ' Connect the wallet that deployed its contracts first.' : ''}
      </>
    );
  } else if (slugOk && onchain.data === 0) slugHint = <span className="verum">Available on the registry.</span>;
  else if (slugOk && onchain.isFetched && onchain.data === null) {
    slugHint = 'Couldn’t read the registry right now. If the slug is taken, the transaction is rejected before it’s sent.';
  }

  // ---- contracts
  const parsedContracts = contracts.map((r) => parseAddress(r.value));
  const dupes = new Set(parsedContracts.filter((a, i) => a && parsedContracts.indexOf(a) !== i));
  const contractList = [...new Set(parsedContracts.filter((a): a is string => a !== null))];
  // An empty row is ignored (it isn't sent), so it never blocks the form.
  const filledRows = contracts.filter((r) => r.value.trim() !== '');
  const contractsBlocked = filledRows.some((r) => {
    const v = verdicts[r.key]?.verdict ?? 'checking';
    return v === 'block' || v === 'checking';
  });
  // Claim rule (owner decision 16 Dec): a pre-indexed page can only be claimed by a wallet that
  // deployed, or is the on-chain owner of, at least one of the contracts listed.
  const claimAllowed = filledRows.some((r) => verdicts[r.key]?.mine) && pageClaimable.data !== false;
  const setVerdict = useMemo(() => {
    const cache = new Map<number, (v: RowCheck) => void>();
    return (key: number) => {
      if (!cache.has(key)) {
        cache.set(key, (v) =>
          setVerdicts((m) => (m[key]?.verdict === v.verdict && m[key]?.mine === v.mine ? m : { ...m, [key]: v })),
        );
      }
      return cache.get(key)!;
    };
  }, []);

  // ---- team wallets
  const parsedTeam = team.map((r) => parseAddress(r.value));
  const teamErrors = team.map((r, i) => {
    if (!r.value.trim()) return null;
    const a = parsedTeam[i];
    if (!a) return 'Not a 0x… or qie1… address.';
    if (parsedTeam.indexOf(a) !== i) return 'Listed twice.';
    if (contractList.includes(a)) return 'This is one of your contracts, not a wallet.';
    return null;
  });
  const teamList = [...new Set(parsedTeam.filter((a): a is string => a !== null))];

  // ---- milestones
  const slotResults = slots.map(slotInput);
  const milestones = slotResults.filter((m): m is MilestoneInput => typeof m === 'object');
  const milestonesBad = slotResults.some((m) => typeof m === 'string' && m !== 'none');

  // ---- metadata
  const meta = projectMetadataSchema.safeParse({
    name: name.trim(),
    track: track.trim() === '' ? undefined : track,
    repo: repo.trim() || undefined,
    site: site.trim() || undefined,
    logo: logo.trim() || undefined,
    team_wallets: teamList,
  });
  const metaIssue = (key: string) => (meta.success ? null : (meta.error.issues.find((i) => i.path[0] === key)?.message ?? null));
  const touched = (v: string) => v.trim() !== '';
  let metadataURI: string | null = null;
  let metaTooLarge = false;
  if (meta.success) {
    try {
      metadataURI = encodeMetadataURI(meta.data);
    } catch {
      metaTooLarge = true;
    }
  }

  const problems: string[] = [];
  if (!REGISTRY) problems.push('No registry is configured for this deployment.');
  if (account.status !== 'connected') problems.push(`Connect ${QIE_WALLET_NAME}.`);
  if (!slugOk || slugError) problems.push('Pick an available slug.');
  if (!meta.success) problems.push('Fill in the project name and track, and fix any link that isn’t a full URL.');
  if (metaTooLarge) problems.push('The project details are too long for the registry metadata.');
  if (contractList.length === 0) problems.push('Add at least one contract.');
  else if (contractsBlocked) problems.push('Fix or wait for the contract checks.');
  else if (claim && !claimAllowed) {
    problems.push(
      'This wallet didn’t deploy any of this page’s contracts and isn’t their on-chain owner, so it can’t claim it. Connect the ' +
        'deployer’s wallet (or the contracts’ current owner).',
    );
  }
  if ((claim ?? preindexed) && me !== null && pageClaimable.isPending) problems.push('Checking who may use this slug…');
  if (teamErrors.some(Boolean)) problems.push('Fix the team wallets.');
  if (milestonesBad) problems.push('Fix the milestones.');
  const busy = phase.k === 'switching' || phase.k === 'signing' || phase.k === 'pending';

  const submit = async () => {
    if (!REGISTRY || !metadataURI || account.status !== 'connected' || problems.length) return;
    const chainId = REGISTRY.chainId as RegistryChainId;
    let milestoneArgs: ReturnType<typeof toMilestoneArgs>;
    try {
      milestoneArgs = toMilestoneArgs(milestones);
    } catch (e) {
      setPhase({ k: 'error', message: `Fix the milestones: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const request = {
      chainId,
      address: REGISTRY.address,
      abi: verumRegistryAbi,
      functionName: 'registerFull',
      args: [slug, metadataURI, contractList as Hex[], milestoneArgs],
    } as const;
    let hash: Hex | undefined;
    try {
      setPhase({ k: 'switching' });
      await ensureChain(account.connector, chainId);
      setPhase({ k: 'signing' });
      // Catch a revert (SlugTaken, DuplicateContract, …) before the wallet asks for a signature.
      // If the RPC can't simulate at all, let the wallet estimate instead.
      try {
        await simulateContract(wagmiConfig, { ...request, account: account.address });
      } catch (e) {
        if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError)) throw e;
      }
      hash = await writeContract(wagmiConfig, request);
      setPhase({ k: 'pending', hash });
      const receipt = await waitForTransactionReceipt(wagmiConfig, { chainId, hash, timeout: 180_000 });
      if (receipt.status !== 'success') throw new Error('The transaction reverted on-chain.');
      navigate(`/p/${slug}`, { state: { registeredTx: hash } });
    } catch (e) {
      setPhase({ k: 'error', message: walletErrorMessage(e), hash });
    }
  };

  const testnet = REGISTRY?.network === 'testnet';

  return (
    <ol className={s.steps}>
      <Step n={1} title={`Connect ${QIE_WALLET_NAME}`}>
        <ConnectPanel />
        <p className={`${s.msg} muted`}>The connected wallet becomes the project owner on the registry.</p>
      </Step>

      <Step n={2} title="Project">
        <div className={s.grid}>
          <Field id={ids.slug} label="Slug" error={slugError} hint={slugHint}>
            <input
              id={ids.slug}
              className="input mono"
              value={slug}
              readOnly={claim !== null}
              spellCheck={false}
              autoComplete="off"
              maxLength={32}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
            />
          </Field>
          <Field id={ids.name} label="Name" error={touched(name) ? metaIssue('name') : null}>
            <input id={ids.name} className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field id={ids.track} label="Hackathon track" hint="The track number you entered, e.g. 5." error={touched(track) ? metaIssue('track') : null}>
            <input id={ids.track} className="input num" inputMode="numeric" value={track} onChange={(e) => setTrack(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field id={ids.repo} label="Repository (optional)" error={touched(repo) ? metaIssue('repo') : null}>
            <input id={ids.repo} className="input" value={repo} placeholder="https://github.com/…" onChange={(e) => setRepo(e.target.value)} />
          </Field>
          <Field id={ids.site} label="Website (optional)" error={touched(site) ? metaIssue('site') : null}>
            <input id={ids.site} className="input" value={site} placeholder="https://…" onChange={(e) => setSite(e.target.value)} />
          </Field>
          <Field id={ids.logo} label="Logo URL (optional)" error={touched(logo) ? metaIssue('logo') : null}>
            <input id={ids.logo} className="input" value={logo} placeholder="https://…/logo.png" onChange={(e) => setLogo(e.target.value)} />
          </Field>
        </div>
      </Step>

      <Step n={3} title="Contracts" aside={`${contractList.length} / ${MAX_CONTRACTS_PER_PROJECT}`}>
        <p className={`${s.msg} muted`}>Your QIE mainnet contracts. Each one is checked on the explorer as you type.</p>
        {contracts.map((r, i) => (
          <ContractRow
            key={r.key}
            row={r}
            duplicate={dupes.has(parsedContracts[i] ?? '')}
            me={me}
            claimSlug={claim?.slug ?? null}
            removable={contracts.length > 1}
            onChange={(v) => setContracts((cs) => cs.map((c) => (c.key === r.key ? { ...c, value: v } : c)))}
            onRemove={() => setContracts((cs) => cs.filter((c) => c.key !== r.key))}
            onVerdict={setVerdict(r.key)}
          />
        ))}
        {contracts.length < MAX_CONTRACTS_PER_PROJECT && (
          <button type="button" className="btn btn-sm" onClick={() => setContracts((cs) => [...cs, newRow()])}>
            Add contract
          </button>
        )}
      </Step>

      <Step n={4} title="Team wallets" aside="optional">
        <p className={`${s.msg} muted`}>
          Wallets you or your team use. Their activity counts in Recorded but is flagged <span className="mono">team</span> and left out of Verum
          numbers. Declaring them is the honest default.
        </p>
        {team.map((r, i) => (
          <div key={r.key} className={s.listRow}>
            <div className={s.listInput}>
              <input
                className="input mono"
                aria-label={`Team wallet ${i + 1}`}
                value={r.value}
                placeholder="0x… or qie1…"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setTeam((ts) => ts.map((t) => (t.key === r.key ? { ...t, value: e.target.value } : t)))}
              />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTeam((ts) => ts.filter((t) => t.key !== r.key))}>
                Remove
              </button>
            </div>
            {teamErrors[i] && <div className={`${s.check} noise`}>{teamErrors[i]}</div>}
          </div>
        ))}
        <div className={s.row}>
          {team.length < MAX_TEAM_WALLETS && (
            <button type="button" className="btn btn-sm" onClick={() => setTeam((ts) => [...ts, newRow()])}>
              Add team wallet
            </button>
          )}
          {me && !teamList.includes(me) && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTeam((ts) => [...ts.filter((t) => t.value.trim()), newRow(me)])}>
              Add my connected wallet
            </button>
          )}
        </div>
      </Step>

      <Step n={5} title="Milestones" aside={`up to ${MAX_MILESTONES}`}>
        <p className={`${s.msg} muted`}>
          Measured on Verum (organic) numbers. When one is met, Verum marks it on-chain with the proof transaction.
        </p>
        <div className={s.slots}>
          {slots.map((sl, i) => (
            <MilestoneSlot key={i} i={i} slot={sl} onChange={(next) => setSlots((ss) => ss.map((x, k) => (k === i ? next : x)))} />
          ))}
        </div>
      </Step>

      <Step n={6} title="Review and sign">
        <dl className={s.review}>
          <dt>Page</dt>
          <dd className="mono">/p/{slug || '…'}</dd>
          <dt>Name · track</dt>
          <dd>
            {name || '…'} · {track ? `Track ${track}` : '…'}
          </dd>
          <dt>Owner</dt>
          <dd>{me ? <Address address={me} /> : <span className="muted">connect a wallet</span>}</dd>
          <dt>Contracts</dt>
          <dd>
            {contractList.length ? (
              <span className={s.addrList}>
                {contractList.map((a) => (
                  <Address key={a} address={a} />
                ))}
              </span>
            ) : (
              '…'
            )}
          </dd>
          <dt>Team wallets</dt>
          <dd>{teamList.length ? teamList.length : 'none'}</dd>
          <dt>Milestones</dt>
          <dd>
            {milestones.length ? (
              <ul className={s.msList}>
                {milestones.map((m, i) => (
                  <li key={i}>
                    {MILESTONE_LABEL[m.metric]} ≥ {fmtTarget(m)} within {m.window_days} days
                  </li>
                ))}
              </ul>
            ) : (
              'none'
            )}
          </dd>
          <dt>Transaction</dt>
          <dd className="mono">
            registerFull(slug, metadataURI, {contractList.length} contract{contractList.length === 1 ? '' : 's'}, milestones[3])
            {REGISTRY && (
              <span className="muted">
                {' '}
                on <Address address={REGISTRY.address} /> · QIE {REGISTRY.network}
              </span>
            )}
          </dd>
        </dl>

        {testnet && (
          <p className={`${s.msg} ${s.testnet}`}>
            This deployment records registrations on the QIE <strong>testnet</strong> registry, while Verum measures your{' '}
            <strong>mainnet</strong> contracts. You need a little testnet QIE for gas (
            <a href={QIE_TESTNET_FAUCET} target="_blank" rel="noreferrer">
              faucet
            </a>
            ) and the testnet toggle on in {QIE_WALLET_NAME}.
          </p>
        )}

        {problems.length > 0 && account.status === 'connected' && (
          <ul className={s.problems}>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}

        <div className={s.submitRow}>
          <button type="button" className="btn btn-primary" disabled={problems.length > 0 || busy} onClick={() => void submit()}>
            {phase.k === 'switching'
              ? 'Switching network…'
              : phase.k === 'signing'
                ? 'Confirm in your wallet…'
                : phase.k === 'pending'
                  ? 'Waiting for the block…'
                  : claim
                    ? 'Claim with one signature'
                    : 'Register with one signature'}
          </button>
          {phase.k === 'pending' && (
            <span className="muted">
              Sent: <TxLink hash={phase.hash} base={REGISTRY?.explorer} />
            </span>
          )}
        </div>
        {phase.k === 'error' && (
          <p className="noise" role="alert">
            {phase.message}
            {phase.hash && (
              <>
                {' '}
                <TxLink hash={phase.hash} base={REGISTRY?.explorer} />
              </>
            )}
          </p>
        )}
      </Step>
    </ol>
  );
};

// ---------------------------------------------------------------- page

const ClaimGate = ({ slug }: { slug: string }) => {
  const project = useProject(slug);
  const p = project.data?.data;
  if (project.isError) {
    return project.error instanceof ApiRequestError && project.error.status === 404 ? (
      <div className={s.gate}>
        <p>Verum has no page at /p/{slug} to claim.</p>
        <Link to="/register" className="btn">
          Register a new project
        </Link>
      </div>
    ) : (
      <ErrorNote error={project.error} what="this project" />
    );
  }
  if (!p) return <Skeleton h={320} />;
  if (p.claimed) {
    return (
      <div className={s.gate}>
        <p>
          {p.name} is already claimed{p.owner_address ? <> by <Address address={p.owner_address} link /></> : null}.
        </p>
        <Link to={`/p/${slug}`} className="btn">
          Open the dashboard
        </Link>
      </div>
    );
  }
  return <RegisterForm claim={p} />;
};

export default function Register() {
  const { slug } = useParams();
  useDocumentTitle(slug ? `Claim ${slug} · Verum` : 'Register · Verum');
  return (
    <div className="page">
      <header className={s.header}>
        <h1 className={`${s.h1} display`}>{slug ? `Claim ${slug}` : 'Register your project'}</h1>
        <p className="muted">
          One signature records your contracts, team wallets and milestones in the Verum registry. Verum then backfills your contracts’ history
          and shows Verum (organic) numbers next to Recorded ones.
        </p>
      </header>
      <Rule>Connect · Describe · Sign</Rule>
      <WalletProvider>{slug ? <ClaimGate slug={slug} /> : <RegisterForm claim={null} />}</WalletProvider>
    </div>
  );
}
