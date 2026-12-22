/**
 * `/p/:slug` Project dashboard (§7.6), in the order a judge reads it:
 * header · KPI row · main chart · milestones · signal panel · cohorts · top methods · Seals · contracts.
 * Every number comes from the API (Postgres); nothing is recomputed here (§12). Skeletons are sized
 * to the final layout. The Watch button is an on-chain tx; it and the creator-signature buttons load
 * wagmi lazily, so the dashboard's own chunk stays wallet-free.
 */
import {
  LABELS,
  METRIC_DEFINITIONS,
  safeHttpUrl,
  PRICE_SOURCE_LABELS,
  VERUM_SCORE_FORMULA,
  VERUM_SCORE_WEIGHTS,
  type PriceSource,
  type ProjectDto,
  type ProjectStatsDto,
} from '@verum/shared';
import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ErrorNote, ExtIcon, PROVISIONAL_REASON, ProvisionalBadge, Rule, Skeleton, Time, TxLink } from '../components/bits';
import { Omnibox } from '../components/Omnibox';
import { WalletsChart } from '../components/WalletsChart';
import { ApiRequestError, type MetricRange } from '../lib/api';
import { REGISTRY, badgeMarkdown, badgeUrl, projectUrl } from '../lib/env';
import { DASH, fmtDecimal, fmtInt, fmtPct, fmtScore, fmtUsd, trackLabel } from '../lib/format';
import { useCopy, useDocumentTitle } from '../lib/hooks';
import { whenIdle } from '../lib/idle';
import { SceneBackdrop } from '../scene/SceneBackdrop';
import { prefersReducedMotion } from '../scene/quality';
import { useMetrics, useProject, useSnapshots, useSync } from '../lib/queries';
import { CohortPanel, ContractsPanel, MethodsPanel, MilestonesPanel, SealsPanel, SignalPanel } from './ProjectSections';
import s from './Project.module.css';

const WatchButton = lazy(() => import('../wallet/WatchButton'));

const def = (id: (typeof METRIC_DEFINITIONS)[number]['id']) => METRIC_DEFINITIONS.find((d) => d.id === id)?.definition ?? '';

const Kpi = ({
  label,
  value,
  sub,
  tone,
  title,
  badge,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'verum' | 'recorded';
  title?: string;
  badge?: ReactNode;
}) => (
  <div className={`${s.kpi} glass`} title={title}>
    <div className={s.kpiLabel}>
      {label}
      {badge}
    </div>
    <div className={`${s.kpiValue} display num ${tone ?? ''}`}>{value}</div>
    {sub !== undefined && <div className={`${s.kpiSub} num`}>{sub}</div>}
  </div>
);

const KpiSkeleton = () => (
  <div className={`${s.kpi} glass`}>
    <Skeleton w={90} h={12} />
    <Skeleton w={80} h={44} />
    <Skeleton w={110} h={12} />
  </div>
);

const ScoreDetails = ({ st }: { st: ProjectStatsDto }) => {
  const w = VERUM_SCORE_WEIGHTS;
  const term = (weight: number, v: number | null) => (v === null ? DASH : (weight * v).toFixed(1));
  const rows: [string, number, number | null, string][] = [
    ['organic / raw unique wallets', w.organicShare, st.organic_share_30d, fmtPct(st.organic_share_30d)],
    ['D7 retention', w.d7Retention, st.d7_retention_30d, fmtPct(st.d7_retention_30d)],
    ['1 − top-10 wallet tx share', w.oneMinusTop10TxShare, st.top10_share_30d === null ? null : 1 - st.top10_share_30d, st.top10_share_30d === null ? DASH : fmtPct(1 - st.top10_share_30d)],
    ['1 − fresh_single share', w.oneMinusFreshSingleShare, st.fresh_single_share_30d === null ? null : 1 - st.fresh_single_share_30d, st.fresh_single_share_30d === null ? DASH : fmtPct(1 - st.fresh_single_share_30d)],
  ];
  return (
    <details className={s.scoreDetails}>
      <summary>How the {LABELS.score} is computed</summary>
      <p className="mono">{VERUM_SCORE_FORMULA}. Inputs cover the last 30 days.</p>
      <table className={s.scoreTable}>
        <thead>
          <tr>
            <th scope="col">Term</th>
            <th scope="col">Weight</th>
            <th scope="col">Value</th>
            <th scope="col">Points</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, weight, v, shown]) => (
            <tr key={name}>
              <td>{name}</td>
              <td className="num">{weight}</td>
              <td className="num">{shown}</td>
              <td className="num">{st.score_provisional && name === 'D7 retention' ? 'not yet measured' : term(weight, v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {st.score_provisional && <p className="muted">{PROVISIONAL_REASON}</p>}
    </details>
  );
};

const RANGES: MetricRange[] = ['7d', '30d', '90d', 'all'];

const ChartPanel = ({ slug }: { slug: string }) => {
  const [range, setRange] = useState<MetricRange>('30d');
  const metrics = useMetrics(slug, range);
  return (
    <section className={`${s.section} panel`} aria-labelledby="chart-h">
      <div className={s.sectionHead}>
        <h2 id="chart-h" className={s.h2}>
          Daily wallets
        </h2>
        <div className={s.segmented} role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} className={range === r ? s.segOn : ''} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </div>
      </div>
      {metrics.isError ? (
        <ErrorNote error={metrics.error} what="daily metrics" />
      ) : metrics.data ? (
        <WalletsChart rows={metrics.data.data} loading={metrics.isPlaceholderData} />
      ) : (
        <Skeleton h={316} />
      )}
    </section>
  );
};

const SyncBar = ({ slug, project }: { slug: string; project: ProjectDto }) => {
  const pending = project.contracts.some((c) => c.sync_status !== 'synced');
  const sync = useSync(slug, pending);
  const d = sync.data?.data;
  if (!pending || !d || d.status === 'synced') return null;
  return (
    <div className={s.sync} role="status">
      <div className={s.syncText}>
        {d.status === 'error' ? (
          <span className="noise">Sync error. Retrying.</span>
        ) : d.status === 'queued' ? (
          'Queued for backfill…'
        ) : (
          <>Backfilling… {fmtPct(d.progress, 0)}</>
        )}
        {d.last_synced_block !== null && <span className="muted mono"> · block {fmtInt(d.last_synced_block)}</span>}
      </div>
      <div className={s.syncTrack}>
        <div className={s.syncFill} style={{ width: `${Math.round(d.progress * 100)}%` }} />
      </div>
    </div>
  );
};

const Header = ({ project }: { project: ProjectDto }) => {
  const share = useCopy();
  const badge = useCopy();
  const ownerVerified = project.claimed && project.contracts.length > 0 && project.contracts.every((c) => c.ownership === 'owner_verified');
  // Anyone can register any name and links. Until the owner is verified, the page shows neither the
  // links nor the logo, so a copy of a known project can't send visitors to its own site (22 Dec 2026 review).
  const trusted = !project.claimed || ownerVerified;
  const repo = trusted ? safeHttpUrl(project.repo) : null;
  const website = trusted ? safeHttpUrl(project.website) : null;
  const logo = trusted ? safeHttpUrl(project.logo_url) : null;
  return (
    <header className={s.header}>
      <div className={s.identity}>
        {logo ? (
          <img src={logo} alt="" width={48} height={48} className={s.logo} referrerPolicy="no-referrer" />
        ) : (
          <span className={`${s.logo} ${s.monogram} display`} aria-hidden="true">
            {project.name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <div className={s.titleBlock}>
          <h1 className={`${s.h1} display`}>{project.name}</h1>
          <div className={s.meta}>
            {project.track !== null && <span className="chip">{trackLabel(project.track)}</span>}
            {project.claimed ? (
              <span
                className={ownerVerified ? 'chip chip-verum' : 'chip'}
                title={project.registry_network === 'testnet' ? 'Claimed on the QIE testnet registry (until the mainnet registry deploy).' : undefined}
              >
                Claimed{project.registry_network === 'testnet' ? ' · testnet' : ''}
              </span>
            ) : (
              <Link to={`/claim/${project.slug}`} className={s.claimLink}>
                Unclaimed — is this yours?
              </Link>
            )}
            {ownerVerified && (
              <span
                className="chip chip-verum"
                title="The project’s wallet deployed or owns every contract listed here, or their deployer signed a proof for it. The name, links and team are the project’s own words: Verum doesn’t check them."
              >
                Deployer verified
              </span>
            )}
            {project.claimed && !ownerVerified && (
              <span
                className="chip chip-noise"
                title="Claimed, but the owner neither deployed every contract listed here nor owns it on-chain. Its links are hidden. It becomes “Deployer verified” once each contract’s deployer signs an ownership proof, or the owner becomes its on-chain owner."
              >
                Unverified owner
              </span>
            )}
            {repo && (
              <a href={repo} target="_blank" rel="noopener noreferrer" className={s.metaLink}>
                Repo <ExtIcon />
              </a>
            )}
            {website && (
              <a href={website} target="_blank" rel="noopener noreferrer" className={s.metaLink}>
                Site <ExtIcon />
              </a>
            )}
          </div>
        </div>
      </div>
      <div className={s.actions}>
        {project.claimed && project.onchain_project_id !== null && REGISTRY && project.registry_network === REGISTRY.network && (
          <Suspense fallback={<button type="button" className="btn" disabled>Watch</button>}>
            <WatchButton onchainId={project.onchain_project_id} />
          </Suspense>
        )}
        <button type="button" className="btn" onClick={() => void share.copy(projectUrl(project.slug))}>
          {share.copied ? 'Link copied' : 'Share'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => void badge.copy(badgeMarkdown(project.slug))}
          title={`Copies the README snippet: ${badgeMarkdown(project.slug)}`}
        >
          <img src={badgeUrl(project.slug)} alt="" height={20} className={s.badgePreview} />
          {badge.copied ? 'Snippet copied' : 'Badge'}
        </button>
      </div>
    </header>
  );
};

const KpiRow = ({ st, priceSource }: { st: ProjectStatsDto | null; priceSource: PriceSource | null }) => {
  if (!st) {
    return (
      <div className={s.kpis}>
        <p className={`${s.noStats} muted`}>No metrics yet: the first rollup runs after the backfill finishes (every 10 min).</p>
      </div>
    );
  }
  return (
    <>
      <div className={s.kpis}>
        <Kpi label={`${LABELS.organic} WAU`} value={fmtInt(st.organic_wau)} tone="verum" title={`${def('dau_wau_mau')} Organic wallets only.`} sub={`DAU ${fmtInt(st.organic_dau)} · MAU ${fmtInt(st.organic_mau)}`} />
        <Kpi label={`${LABELS.raw} WAU`} value={fmtInt(st.raw_wau)} tone="recorded" title={`${def('dau_wau_mau')} All wallets.`} sub={`DAU ${fmtInt(st.raw_dau)} · MAU ${fmtInt(st.raw_mau)}`} />
        <Kpi
          label="Total wallets"
          value={fmtInt(st.cumulative_organic)}
          tone="verum"
          title={`All-time unique wallets. ${def('unique_wallets')}`}
          sub={
            <>
              <span className="recorded">{fmtInt(st.cumulative_wallets)}</span> {LABELS.raw.toLowerCase()}
            </>
          }
        />
        <Kpi label="Txs (30d)" value={fmtInt(st.tx_count_30d)} title="Distinct transaction hashes touching any of the project’s contracts, last 30 days." sub={st.attester_txs > 0 ? `${fmtPct(st.success_rate_30d)} success · ${fmtInt(st.attester_txs)} Seal txs not counted` : `${fmtPct(st.success_rate_30d)} success`} />
        <Kpi
          label="USD volume (30d)"
          value={fmtUsd(st.usd_volume_30d)}
          title={`${def('volume')} A day with native volume but no price has no USD volume.`}
          sub={
            <>
              {fmtDecimal(st.qie_volume_30d, 0)} QIE + {fmtDecimal(st.qusdc_volume_30d, 0)} QUSDC
              <span className={s.priceSrc}>{priceSource ? PRICE_SOURCE_LABELS[priceSource] : st.usd_volume_30d === null ? 'no price' : ''}</span>
            </>
          }
        />
        <Kpi
          label={LABELS.score}
          value={fmtScore(st.verum_score)}
          title={VERUM_SCORE_FORMULA}
          badge={st.score_provisional ? <ProvisionalBadge /> : undefined}
          sub={`top-10 wallets: ${fmtPct(st.top10_share_30d)} of txs`}
        />
      </div>
      <div className={s.asOf}>
        <span className="muted">
          Updated <Time iso={st.as_of} />
        </span>
        <ScoreDetails st={st} />
      </div>
    </>
  );
};

const NotFound = ({ slug }: { slug: string }) => (
  <div className={s.notFound}>
    <h1 className={`${s.h1} display`}>No project at /p/{slug}</h1>
    <p className="muted">It isn’t registered or pre-indexed. Paste a contract address to peek at it, or register it.</p>
    <Omnibox size="md" />
    <Link to="/register" className="btn">
      Register a project
    </Link>
  </div>
);

/** Shown after /register redirects here, until the registry listener has recorded the claim. */
const Registered = ({ tx }: { tx: string }) => (
  <div className={`${s.registered} panel`} role="status">
    Registered on-chain <TxLink hash={tx} base={REGISTRY?.explorer} />. Verum’s registry listener picks it up within about a minute, then
    backfills your contracts. This page updates by itself.
  </div>
);

/** Lenis on the project page (§7.2), lazy, never under reduced motion. Boxes that scroll vertically opt out (data-lenis-prevent); tables that only scroll sideways opt out of horizontal gestures only (data-lenis-prevent-horizontal), so the page scrolls the same everywhere. */
const useLenis = () =>
  useEffect(() => {
    if (prefersReducedMotion()) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    const cancelIdle = whenIdle(
      () =>
        void import('../motion/lenis').then(({ startLenis }) => {
          if (!cancelled) stop = startLenis();
        }),
    );
    return () => {
      cancelled = true;
      cancelIdle();
      stop?.();
    };
  }, []);

export default function Project() {
  const { slug = '' } = useParams();
  useLenis();
  const registeredTx = (useLocation().state as { registeredTx?: string } | null)?.registeredTx ?? null;
  const project = useProject(slug, registeredTx !== null);
  const p = project.data?.data;
  useDocumentTitle(p ? `${p.name} · Verum` : 'Verum');
  // Every hook runs before the early returns below: React needs the same hooks on every render
  // (a 404 after a loading render used to crash the page to a blank screen).
  const seals = useSnapshots(slug, !project.isError).data?.data;

  if (project.isError) {
    const notFound = project.error instanceof ApiRequestError && project.error.status === 404;
    if (notFound && registeredTx) {
      return (
        <div className="page" style={{ paddingTop: 40 }}>
          <h1 className={`${s.h1} display`}>/p/{slug}</h1>
          <Registered tx={registeredTx} />
          <Skeleton h={120} />
        </div>
      );
    }
    return (
      <div className="page">
        {notFound ? (
          <NotFound slug={slug} />
        ) : (
          <div className={s.notFound}>
            <ErrorNote error={project.error} what="this project" />
          </div>
        )}
      </div>
    );
  }

  // The Line behind the header: this project's Verum score (§7.4); its Seals send the pulse.
  const score = p?.stats?.verum_score;
  return (
    <div className="page">
      <SceneBackdrop variant="project" line={score === null || score === undefined ? null : score / 100} seals={seals} />
      {p ? (
        <>
          {registeredTx && !p.claimed && <Registered tx={registeredTx} />}
          <Header project={p} />
          <SyncBar slug={slug} project={p} />
          <KpiRow st={p.stats} priceSource={project.data?.meta.price_source ?? null} />
        </>
      ) : (
        <>
          <header className={s.header}>
            <div className={s.identity}>
              <Skeleton w={48} h={48} />
              <div className={s.titleBlock}>
                <Skeleton w={220} h={40} />
                <Skeleton w={160} h={22} />
              </div>
            </div>
          </header>
          <div className={s.kpis}>
            {Array.from({ length: 6 }, (_, i) => (
              <KpiSkeleton key={i} />
            ))}
          </div>
          <div className={s.asOf}>
            <Skeleton w={180} h={14} />
          </div>
        </>
      )}

      <Rule>
        {LABELS.raw} · {LABELS.organic} · Sealed
      </Rule>
      <ChartPanel slug={slug} />
      <div className={s.grid2}>
        <MilestonesPanel slug={slug} claimed={p?.claimed ?? false} />
        <SignalPanel slug={slug} counts={p?.stats?.flag_counts ?? null} loading={!p} />
      </div>
      <div className={s.grid2}>
        <CohortPanel slug={slug} />
        <MethodsPanel stats={p?.stats ?? null} contracts={p?.contracts ?? []} loading={!p} />
      </div>
      <SealsPanel slug={slug} />
      <ContractsPanel project={p ?? null} />
    </div>
  );
}
