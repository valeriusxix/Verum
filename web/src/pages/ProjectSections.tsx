/** Dashboard sections 4–9 (§7.6): milestones, signals, cohorts, top methods, Seals, contracts. */
import {
  LABELS,
  MILESTONE_CLOCK_DAYS,
  NON_ORGANIC_FLAGS,
  WALLET_FLAGS,
  WALLET_FLAG_RULES,
  type CohortDto,
  type ContractDto,
  type MilestoneDto,
  type MilestoneMetric,
  type ProjectDto,
  type ProjectStatsDto,
  type WalletFlag,
} from '@verum/shared';
import { Suspense, lazy, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Address, Empty, ErrorNote, SealStamp, Skeleton, Time, TxLink } from '../components/bits';
import { REGISTRY } from '../lib/env';
import { DASH, MILESTONE_LABEL, fmtDay, fmtInt, fmtPct, fmtUsd, shortHash } from '../lib/format';
import { methodLabel, useMethodNames } from '../lib/methods';
import { useCohorts, useFlags, useMilestones, useSnapshots } from '../lib/queries';
import type { RecomputeResult } from '../lib/seal';
import s from './Project.module.css';

// ---------------------------------------------------------------- 4. milestones

const fmtMilestone = (metric: MilestoneMetric, v: string | null) =>
  v === null ? DASH : metric === 'd7_retention' ? fmtPct(Number(v)) : metric === 'usd_volume_30d' ? fmtUsd(v) : fmtInt(Number(v));

const MilestoneBar = ({ m }: { m: MilestoneDto }) => {
  // Same rule as the attester: the project's clock start + this milestone's window.
  const deadline = m.deadline;
  const pct = m.progress === null ? 0 : Math.round(m.progress * 100);
  return (
    <li className={s.milestone}>
      <div className={s.msHead}>
        <span>{MILESTONE_LABEL[m.metric]}</span>
        <span className="num">
          {fmtMilestone(m.metric, m.current)} <span className="muted">/ {fmtMilestone(m.metric, m.target)}</span>
        </span>
      </div>
      <div
        className={s.msTrack}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`${MILESTONE_LABEL[m.metric]}: ${pct}% of target`}
      >
        <div className={s.msFill} style={{ width: `${pct}%` }} />
      </div>
      <div className={s.msFoot}>
        {m.reached_at ? (
          <span className="sealed">
            Reached <Time iso={m.reached_at} withTime={false} />
            {m.reached_tx && (
              <>
                {' · '}
                <TxLink hash={m.reached_tx} base={REGISTRY?.explorer} />
              </>
            )}
          </span>
        ) : (
          <span className="muted">
            {pct}% · target ≥ {fmtMilestone(m.metric, m.target)} · {m.window_days}-day window
            {deadline ? ` · open until ${fmtDay(deadline)}` : ''}
          </span>
        )}
      </div>
    </li>
  );
};

export const MilestonesPanel = ({ slug, claimed }: { slug: string; claimed: boolean }) => {
  const q = useMilestones(slug);
  const d = q.data?.data;
  const clock = d?.clock;
  const today = new Date().toISOString().slice(0, 10);
  const started = clock ? today >= clock.starts : false;
  return (
    <section className={`${s.section} panel`} aria-labelledby="ms-h">
      <div className={s.sectionHead}>
        <h2 id="ms-h" className={s.h2}>
          Milestones
        </h2>
        {clock && (
          <span
            className={`${s.clock} mono`}
            title={`This project’s ${MILESTONE_CLOCK_DAYS}-day clock: from the day it registered or claimed its page on-chain (never before the winners’ date), ${clock.starts} to ${clock.ends}`}
          >
            {started ? `${clock.days_left} of ${MILESTONE_CLOCK_DAYS} days left` : `${MILESTONE_CLOCK_DAYS}-day clock starts ${fmtDay(clock.starts)}`}
          </span>
        )}
      </div>
      {q.isError ? (
        <ErrorNote error={q.error} what="milestones" />
      ) : !d ? (
        <Skeleton h={120} />
      ) : d.items.length === 0 ? (
        <Empty>{claimed ? 'No milestones set.' : 'No milestones yet. The owner sets three when claiming this project.'}</Empty>
      ) : (
        <ul className={s.msList}>
          {d.items.map((m) => (
            <MilestoneBar key={m.idx} m={m} />
          ))}
        </ul>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- 5. signal panel

const FLAG_TONE: Record<WalletFlag, string> = { team: 'recorded', bot: 'noise', burst: 'noise', fresh_single: 'recorded' };
const LIST_CAP = 200;

const FlagList = ({ slug, flag, total }: { slug: string; flag: WalletFlag; total: number }) => {
  const q = useFlags(slug, flag, LIST_CAP);
  if (q.isError) return <ErrorNote error={q.error} what={`${flag} wallets`} />;
  if (!q.data) return <Skeleton h={60} />;
  const rows = q.data.data;
  return (
    <div className={s.flagListWrap} data-lenis-prevent>
      <ul className={s.flagList}>
        {rows.slice(0, LIST_CAP).map((f) => (
          <li key={f.address} title={f.reason}>
            <Address address={f.address} link />
            <span className={s.flagReason}>{f.reason}</span>
          </li>
        ))}
      </ul>
      {total > LIST_CAP && (
        <p className="muted">
          Showing {LIST_CAP} of {fmtInt(total)}. All of them: <span className="mono">GET /v1/projects/{slug}/flags?flag={flag}</span>
        </p>
      )}
    </div>
  );
};

export const SignalPanel = ({ slug, counts, loading }: { slug: string; counts: Record<WalletFlag, number> | null; loading: boolean }) => {
  const [open, setOpen] = useState<WalletFlag | null>(null);
  return (
    <section className={`${s.section} panel`} aria-labelledby="sig-h">
      <div className={s.sectionHead}>
        <h2 id="sig-h" className={s.h2}>
          Signals
        </h2>
        <span className="muted mono" title="Organic wallet = not team, not bot, not burst">
          organic = not {NON_ORGANIC_FLAGS.join(' / ')}
        </span>
      </div>
      {loading ? (
        <Skeleton h={160} />
      ) : !counts ? (
        <Empty>No flags yet: computed with the first rollup.</Empty>
      ) : (
        <ul className={s.flags}>
          {WALLET_FLAGS.map((f) => {
            const n = counts[f] ?? 0;
            const isOpen = open === f;
            return (
              <li key={f} className={s.flagRow}>
                <button
                  type="button"
                  className={s.flagBtn}
                  aria-expanded={isOpen}
                  disabled={n === 0}
                  onClick={() => setOpen(isOpen ? null : f)}
                  title={WALLET_FLAG_RULES[f]}
                >
                  <span className={`${s.flagName} mono ${FLAG_TONE[f]}`}>{f}</span>
                  <span className={s.flagRule}>{WALLET_FLAG_RULES[f]}</span>
                  <span className={`${s.flagCount} num`}>{fmtInt(n)}</span>
                  <span className={s.chev} aria-hidden="true">
                    {n === 0 ? '' : isOpen ? '−' : '+'}
                  </span>
                </button>
                {isOpen && <FlagList slug={slug} flag={f} total={n} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- 6. cohort heatmap

interface WeekCohort {
  week: string;
  size: number;
  cells: Record<'d1' | 'd7' | 'd30', { v: number | null; partial: boolean }>;
}

const weekOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** Weekly cohorts (Mon–Sun, UTC): each Dn is the size-weighted mean over the week's measured day cohorts. */
export const weeklyCohorts = (rows: CohortDto[]): WeekCohort[] => {
  const by = new Map<string, CohortDto[]>();
  for (const r of rows) {
    const w = weekOf(r.cohort_day);
    by.set(w, [...(by.get(w) ?? []), r]);
  }
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([week, rs]) => {
      const size = rs.reduce((t, r) => t + r.size, 0);
      const cell = (k: 'd1' | 'd7' | 'd30') => {
        const measured = rs.filter((r) => r[k] !== null);
        const den = measured.reduce((t, r) => t + r.size, 0);
        return {
          v: den === 0 ? null : measured.reduce((t, r) => t + r.size * (r[k] as number), 0) / den,
          partial: den > 0 && den < size,
        };
      };
      return { week, size, cells: { d1: cell('d1'), d7: cell('d7'), d30: cell('d30') } };
    });
};

export const CohortPanel = ({ slug }: { slug: string }) => {
  const q = useCohorts(slug);
  const [all, setAll] = useState(false);
  const weeks = useMemo(() => (q.data ? weeklyCohorts(q.data.data) : []), [q.data]);
  const shown = all ? weeks : weeks.slice(0, 12);
  return (
    <section className={`${s.section} panel`} aria-labelledby="coh-h">
      <div className={s.sectionHead}>
        <h2 id="coh-h" className={s.h2}>
          Retention
        </h2>
        <span className="muted mono">weekly organic cohorts</span>
      </div>
      {q.isError ? (
        <ErrorNote error={q.error} what="cohorts" />
      ) : !q.data ? (
        <Skeleton h={220} />
      ) : weeks.length === 0 ? (
        <Empty>No cohorts yet.</Empty>
      ) : (
        <>
          <div className={s.heat} role="table" aria-label="Retention by weekly cohort" data-lenis-prevent>
            <div role="row" className={`${s.heatRow} ${s.heatHead}`}>
              <span role="columnheader">Week of</span>
              <span role="columnheader">Wallets</span>
              <span role="columnheader">D1</span>
              <span role="columnheader">D7</span>
              <span role="columnheader">D30</span>
            </div>
            {shown.map((w) => (
              <div role="row" key={w.week} className={s.heatRow}>
                <span role="rowheader" className="mono">
                  {fmtDay(w.week, 'short')}
                </span>
                <span role="cell" className="num muted">
                  {fmtInt(w.size)}
                </span>
                {(['d1', 'd7', 'd30'] as const).map((k) => {
                  const c = w.cells[k];
                  return (
                    <span
                      role="cell"
                      key={k}
                      className={`${s.heatCell} num`}
                      style={c.v === null ? undefined : { background: `rgba(79, 214, 176, ${(0.06 + 0.64 * c.v).toFixed(3)})`, color: c.v > 0.5 ? 'var(--nox)' : undefined }}
                      title={
                        c.v === null
                          ? `${k.toUpperCase()} window hasn’t passed yet`
                          : `${fmtPct(c.v)} of the week’s cohort active again${c.partial ? ' (only days whose window has passed)' : ''}`
                      }
                    >
                      {c.v === null ? '·' : fmtPct(c.v, 0)}
                      {c.partial && <sup>*</sup>}
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <p className={`${s.note} muted`}>
            D1 = day 1 · D7 = days 7–13 · D30 = days 30–36 after a wallet’s first day. Size-weighted over the week’s day
            cohorts; * = some days’ windows haven’t passed.
            {weeks.length > 12 && (
              <>
                {' '}
                <button type="button" className={s.inlineBtn} onClick={() => setAll((v) => !v)}>
                  {all ? 'Show last 12 weeks' : `Show all ${weeks.length} weeks`}
                </button>
              </>
            )}
          </p>
        </>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- 7. top methods + concentration

export const MethodsPanel = ({ stats, contracts, loading }: { stats: ProjectStatsDto | null; contracts: ContractDto[]; loading: boolean }) => {
  const verified = contracts.filter((c) => c.verified).map((c) => c.address);
  const names = useMethodNames(verified);
  const methods = stats?.top_methods ?? [];
  const max = Math.max(1, ...methods.map((m) => m.count));
  return (
    <section className={`${s.section} panel`} aria-labelledby="meth-h">
      <div className={s.sectionHead}>
        <h2 id="meth-h" className={s.h2}>
          Top methods
        </h2>
        <span className="muted mono">by tx count, all-time</span>
      </div>
      {loading ? (
        <Skeleton h={160} />
      ) : methods.length === 0 ? (
        <Empty>No calls recorded yet.</Empty>
      ) : (
        <ul className={s.methods}>
          {methods.map((m) => {
            const l = methodLabel(m.method, names.data);
            return (
              <li key={m.method}>
                <div className={s.methodHead}>
                  <span className={l.decoded ? '' : 'mono muted'} title={l.decoded ? m.method : 'Selector (no verified ABI for it)'}>
                    {l.name}
                  </span>
                  <span className="num">{fmtInt(m.count)}</span>
                </div>
                <div className={s.methodBar}>
                  <div style={{ width: `${(m.count / max) * 100}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {stats && (
        <div className={s.conc}>
          <div className={s.methodHead}>
            <span title="Concentration: share of txs from the top 10 wallets (last 30 days)">Top-10 wallet share of txs (30d)</span>
            <span className="num">{fmtPct(stats.top10_share_30d)}</span>
          </div>
          <div className={s.methodBar}>
            <div className={s.concFill} style={{ width: `${(stats.top10_share_30d ?? 0) * 100}%` }} />
          </div>
          <p className={`${s.note} muted`}>
            Selectors are the method the wallet called at the top level. Names come from verified ABIs on the explorer.
          </p>
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- 8. Seals

type RowState = { state: 'idle' } | { state: 'working' } | { state: 'done'; r: RecomputeResult } | { state: 'failed'; message: string };

const RecomputeCell = ({ st }: { st: RowState }) => {
  if (st.state === 'idle') return null;
  if (st.state === 'working') return <span className="muted">hashing…</span>;
  if (st.state === 'failed') return <span className="noise">{st.message}</span>;
  const { r } = st;
  const ok = r.hashMatches && r.canonicalMatches;
  const chain =
    r.onchain.status === 'match'
      ? 'on-chain ✓'
      : r.onchain.status === 'no_tx'
        ? 'not yet on-chain'
        : r.onchain.status === 'mismatch'
          ? `on-chain ✗ (${r.onchain.reason})`
          : `on-chain check failed (${r.onchain.reason})`;
  return (
    <span className={ok && r.onchain.status !== 'mismatch' ? 'sealed' : 'noise'} title={`computed ${r.computed}\nstored   ${r.stored}`}>
      {ok ? '✓ match' : '✗ mismatch'} · {chain}
    </span>
  );
};

export const SealsPanel = ({ slug }: { slug: string }) => {
  const seals = useSnapshots(slug);
  const list = seals.data?.data ?? [];
  // The numbers shown are the sealed ones (from the hashed payload), not today's recomputed row.
  const [rows, setRows] = useState<Record<string, RowState>>({});

  const recompute = async (date: string) => {
    setRows((r) => ({ ...r, [date]: { state: 'working' } }));
    try {
      const { recomputeSeal } = await import('../lib/seal');
      const r = await recomputeSeal(slug, date, REGISTRY);
      setRows((x) => ({ ...x, [date]: { state: 'done', r } }));
    } catch (e) {
      setRows((x) => ({ ...x, [date]: { state: 'failed', message: e instanceof Error ? e.message : 'failed' } }));
    }
  };

  const latest = list[0];
  return (
    <section className={`${s.section} panel`} aria-labelledby="seal-h">
      <div className={s.sectionHead}>
        <h2 id="seal-h" className={s.h2}>
          Seals
        </h2>
        <span className="muted mono">daily metric hashes written to the registry</span>
      </div>
      {seals.isError ? (
        <ErrorNote error={seals.error} what="Seals" />
      ) : !seals.data ? (
        <Skeleton h={120} />
      ) : list.length === 0 ? (
        <Empty>
          No Seals yet. Verum writes one each day after 00:05 UTC for every claimed project whose contracts are all deployer-verified,
          starting the day after it registers on the mainnet registry.
        </Empty>
      ) : (
        <div className={s.sealsBody}>
          {latest && (
            <div className={s.sealLatest}>
              <SealStamp date={latest.period_end} hash={latest.metrics_hash} size={72} />
              <div>
                <div className="muted mono">Latest Seal</div>
                <div className="display">{fmtDay(latest.period_end)}</div>
              </div>
            </div>
          )}
          <div className={`${s.tableWrap} slab`} data-lenis-prevent-horizontal>
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">Date (UTC)</th>
                  <th scope="col" className={s.r}>
                    {LABELS.organic} wallets
                  </th>
                  <th scope="col" className={s.r}>
                    {LABELS.raw} wallets
                  </th>
                  <th scope="col" className={s.r}>
                    Txs
                  </th>
                  <th scope="col">Hash</th>
                  <th scope="col">Tx</th>
                  <th scope="col">Verify</th>
                </tr>
              </thead>
              <tbody>
                {list.map((x) => {
                  const st = rows[x.period_end] ?? { state: 'idle' };
                  return (
                    <tr key={x.period_end}>
                      <td className="mono">{x.period_end}</td>
                      <td className={`${s.r} num verum`}>{fmtInt(x.organic_wallets)}</td>
                      <td className={`${s.r} num recorded`}>{fmtInt(x.raw_wallets)}</td>
                      <td className={`${s.r} num`}>{fmtInt(x.tx_count)}</td>
                      <td className="mono" title={x.metrics_hash}>
                        {shortHash(x.metrics_hash)}
                      </td>
                      <td>{x.tx_hash ? <TxLink hash={x.tx_hash} base={REGISTRY?.explorer} /> : <span className="muted">pending</span>}</td>
                      <td className={s.verify}>
                        <button type="button" className="btn btn-sm" onClick={() => void recompute(x.period_end)} disabled={st.state === 'working'}>
                          Recompute
                        </button>
                        <RecomputeCell st={st} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------- 9. contracts

// wagmi loads only when a creator-signature button is on screen.
const ProveOwnership = lazy(() => import('../wallet/ProveOwnership'));
const ProveButton = (p: { slug: string; onchainId: number | null; contract: string; creator: string }) => (
  <Suspense fallback={<button type="button" className="btn btn-sm" disabled>Sign as creator</button>}>
    <ProveOwnership {...p} />
  </Suspense>
);

const OWNERSHIP: Record<ContractDto['ownership'], { label: string; cls: string; title: string }> = {
  owner_verified: {
    label: 'Deployer verified',
    cls: 'chip chip-verum',
    title: 'The project owner deployed this contract, is its on-chain owner(), or the deployer signed a proof for this owner.',
  },
  unverified_claim: {
    label: 'Unverified claim',
    cls: 'chip chip-noise',
    title:
      'The project owner neither deployed this contract nor is its on-chain owner. It stays unverified until the deployer wallet signs an ownership proof.',
  },
  unclaimed: { label: 'Unclaimed', cls: 'chip', title: 'Pre-indexed. No owner has claimed this project yet.' },
};

export const ContractsPanel = ({ project }: { project: ProjectDto | null }) => (
  <section className={`${s.section} panel`} aria-labelledby="ctr-h">
    <div className={s.sectionHead}>
      <h2 id="ctr-h" className={s.h2}>
        Contracts
      </h2>
      {project && <span className="muted mono">{project.contracts.length} tracked</span>}
    </div>
    {project && project.claimed && project.contracts.some((c) => c.ownership === 'unverified_claim') && (
      <p className={`${s.note} muted`}>
        An unverified contract becomes verified when the wallet that deployed it signs a short message for this project (no transaction, no
        gas): connect that wallet and press “Sign as creator”. It is also verified when the project owner is the contract’s on-chain owner.
      </p>
    )}
    {!project ? (
      <Skeleton h={100} />
    ) : project.contracts.length === 0 ? (
      <Empty>No contracts yet.</Empty>
    ) : (
      <div className={`${s.tableWrap} slab`} data-lenis-prevent-horizontal>
        <table className={s.table}>
          <thead>
            <tr>
              <th scope="col">Contract</th>
              <th scope="col">Source</th>
              <th scope="col">Ownership</th>
              <th scope="col">Creator</th>
              <th scope="col">Sync</th>
            </tr>
          </thead>
          <tbody>
            {project.contracts.map((c) => {
              const o = OWNERSHIP[c.ownership];
              return (
                <tr key={c.address}>
                  <td>
                    <div className={s.ctrName}>{c.label ?? 'Contract'}</div>
                    <Address address={c.address} link />
                  </td>
                  <td>{c.verified ? <span className="chip">verified</span> : <span className="muted">unverified</span>}</td>
                  <td>
                    <span className={o.cls} title={o.title}>
                      {o.label}
                    </span>
                    {c.ownership === 'unverified_claim' && c.creator_address && (
                      <div className={s.cellAction}>
                        <ProveButton slug={project.slug} onchainId={project.onchain_project_id} contract={c.address} creator={c.creator_address} />
                      </div>
                    )}
                  </td>
                  <td>{c.creator_address ? <Address address={c.creator_address} link /> : <span className="muted">{DASH}</span>}</td>
                  <td>
                    <span className={c.sync_status === 'error' ? 'noise' : c.sync_status === 'synced' ? '' : 'muted'}>{c.sync_status}</span>
                    {c.last_synced_block !== null && <span className="muted mono"> · #{fmtInt(c.last_synced_block)}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    )}
    {project && project.pending_claims.length > 0 && <PendingClaims project={project} />}
  </section>
);

/** Contracts this project listed on-chain that Verum keeps elsewhere (owner decision 21 Nov). */
const PendingClaims = ({ project }: { project: ProjectDto }) => (
  <div className={s.pending}>
    <h3 className={s.h3}>Listed on-chain, not counted here</h3>
    <ul className={s.pendingList}>
      {project.pending_claims.map((c) => (
        <li key={c.address}>
          <Address address={c.address} link />
          {c.status === 'not_contract' ? (
            <span className="noise">No contract at this address on QIE mainnet.</span>
          ) : (
            <>
              <span className="muted">
                {c.held_by ? (
                  <>
                    Kept on {c.held_by.claimed ? 'the claimed project' : 'the pre-indexed page'}{' '}
                    <Link to={`/p/${c.held_by.slug}`}>{c.held_by.name}</Link>
                  </>
                ) : (
                  'Not assigned to any project'
                )}
                : this project’s owner didn’t deploy it and isn’t its on-chain owner. It moves here when its deployer
                {c.creator_address ? <> (<Address address={c.creator_address} />)</> : null} signs an ownership proof for this project
                {c.onchain_owner ? <>, or when this project’s owner becomes its on-chain owner (now <Address address={c.onchain_owner} />)</> : null}.
              </span>
              {c.creator_address && (
                <ProveButton slug={project.slug} onchainId={project.onchain_project_id} contract={c.address} creator={c.creator_address} />
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  </div>
);
