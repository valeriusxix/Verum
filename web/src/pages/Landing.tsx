/**
 * `/` Landing (§7.6): hero + 3 short sections + footer. The hero is interactive at once: no
 * preloader, no intro animation, nothing starts hidden (§7.1). The WebGL scene (§7.4) and the
 * GSAP/Lenis motion (§7.5) are lazy enhancements loaded after idle; under reduced motion neither loads.
 */
import { LABELS, WALLET_FLAGS, WALLET_FLAG_RULES, type FlagDto, type WalletFlag } from '@verum/shared';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Address, Empty, ErrorNote, Rule, SealStamp, Skeleton, TxLink } from '../components/bits';
import { CountUp } from '../components/CountUp';
import { Omnibox } from '../components/Omnibox';
import { REGISTRY, badgeMarkdown } from '../lib/env';
import { ageOf, fmtAge, fmtDay, fmtDecimal, fmtInt, fmtPct } from '../lib/format';
import { useCopy, useDocumentTitle } from '../lib/hooks';
import { whenIdle } from '../lib/idle';
import { useFlags, useLatestSeals, usePulse, useProject, useProjects } from '../lib/queries';
import { SceneBackdrop } from '../scene/SceneBackdrop';
import { prefersReducedMotion } from '../scene/quality';
import s from './Landing.module.css';

const LiveStrip = () => {
  const pulse = usePulse();
  const p = pulse.data?.data;
  const cell = (label: string, value: ReactNode, title?: string) => (
    <div className={s.stripCell} title={title}>
      <dt>{label}</dt>
      <dd className="num">{pulse.isPending ? <Skeleton w={56} h={20} /> : value}</dd>
    </div>
  );
  const fresh = p?.oracle_health.filter((o) => !o.stale).length ?? 0;
  const strip = (
    <dl className={s.strip} aria-label="Live chain stats">
      {cell('Chain txs today', p ? fmtInt(p.txs_today) : '—', p ? `Since 00:00 UTC on ${p.day}, counted over RPC` : undefined)}
      {cell(
        'Real-activity share',
        p ? <span className="verum">{fmtPct(p.real_share)}</span> : '—',
        p ? `Share of today’s txs not involving known system addresses (${fmtInt(p.system_txs_today)} system txs excluded)` : undefined,
      )}
      {cell('Projects tracked', p ? fmtInt(p.projects_tracked) : '—', p ? `${fmtInt(p.contracts_tracked)} contracts` : undefined)}
      {cell(
        'Oracle health',
        p ? (
          <span className={s.dots} aria-label={`${fresh} of ${p.oracle_health.length} QIE Oracle feeds fresh`}>
            {p.oracle_health.map((o) => (
              <span
                key={o.feed}
                className={`${s.dot} ${o.stale ? s.dotStale : s.dotFresh}`}
                title={`${o.feed}: ${o.answer ? fmtDecimal(o.answer, 4) : '—'} · updated ${fmtAge(o.age_seconds)} ago${o.stale ? ' · stale (> 6 h)' : ''}`}
              />
            ))}
          </span>
        ) : (
          '—'
        ),
      )}
    </dl>
  );
  return pulse.isError ? (
    <>
      {strip}
      <ErrorNote error={pulse.error} what="live chain stats" />
    </>
  ) : (
    strip
  );
};

/** One example per flag type, with its reason. */
const pickFlags = (flags: FlagDto[]) => {
  const out: FlagDto[] = [];
  for (const f of WALLET_FLAGS) {
    const hit = flags.find((x) => x.flag === f);
    if (hit) out.push(hit);
  }
  return out;
};

const FLAG_CLASS: Record<WalletFlag, string> = { team: 'muted', bot: 'noise', burst: 'noise', fresh_single: 'muted' };

const RecordedVsVerum = () => {
  const projects = useProjects();
  const example = projects.data?.[0];
  const project = useProject(example?.slug ?? '');
  const flags = useFlags(example?.slug ?? '', undefined, Boolean(example));
  const st = project.data?.data.stats;
  const loading = projects.isPending || (example && project.isPending);

  return (
    <section className={s.section} aria-labelledby="sec-1" data-reveal-group data-scene-key>
      <Rule id="sec-1">
        {LABELS.raw} · {LABELS.organic}
      </Rule>
      <div className={s.sectionGrid}>
        <div className={s.copy} data-reveal>
          <h2 className={`${s.h2} display`}>Both numbers, always.</h2>
          <p className="muted">
            Recorded counts every wallet that touched a contract. Verum removes the team’s own wallets, bots and sybil
            bursts. Every flagged wallet keeps its reason. Raw is never hidden.
          </p>
        </div>
        <div className={`${s.example} panel`} data-reveal data-float>
          {projects.isError ? (
            <ErrorNote error={projects.error} what="projects" />
          ) : !loading && !example ? (
            <Empty>No projects indexed yet.</Empty>
          ) : (
            <>
              <div className={s.exampleHead}>
                {example ? (
                  <Link to={`/p/${example.slug}`} className={s.exampleName}>
                    {example.name}
                  </Link>
                ) : (
                  <Skeleton w={120} h={20} />
                )}
                <span className="muted mono">all-time wallets</span>
              </div>
              <div className={s.pair}>
                <div>
                  <div className={`${s.big} display num verum`}>{st ? <CountUp value={st.cumulative_organic} format={fmtInt} /> : <Skeleton w={90} h={56} />}</div>
                  <div className={s.bigLabel}>{LABELS.organic}</div>
                </div>
                <div>
                  <div className={`${s.big} display num recorded`}>{st ? <CountUp value={st.cumulative_wallets} format={fmtInt} /> : <Skeleton w={90} h={56} />}</div>
                  <div className={s.bigLabel}>{LABELS.raw}</div>
                </div>
              </div>
              <ul className={s.flagList}>
                {flags.data
                  ? pickFlags(flags.data.data).map((f) => (
                      <li key={f.flag} title={WALLET_FLAG_RULES[f.flag]}>
                        <span className={`${s.flagName} mono ${FLAG_CLASS[f.flag]}`}>{f.flag}</span>
                        <Address address={f.address} />
                        <span className={s.flagReason}>{f.reason}</span>
                      </li>
                    ))
                  : [0, 1, 2].map((i) => (
                      <li key={i}>
                        <Skeleton h={14} />
                      </li>
                    ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </section>
  );
};

const OracleHealth = () => {
  const pulse = usePulse();
  const p = pulse.data?.data;
  return (
    <div className={`${s.oracles} panel`} data-reveal data-float>
      <div className={s.oraclesHead}>
        <h3>QIE Oracles</h3>
        <span className="muted mono">{p ? `QIE ${fmtDecimal(p.qie_usd, 4)} USD · price via ${p.price_source === 'oracle' ? 'QIE Oracle' : 'explorer'}` : ''}</span>
      </div>
      <table className={s.oracleTable}>
        <thead>
          <tr>
            <th scope="col">Feed</th>
            <th scope="col" className={s.r}>
              Answer
            </th>
            <th scope="col" className={s.r}>
              Age
            </th>
          </tr>
        </thead>
        <tbody>
          {p
            ? p.oracle_health.map((o) => (
                <tr key={o.feed}>
                  <td>
                    <span className={`${s.dot} ${o.stale ? s.dotStale : s.dotFresh}`} aria-hidden="true" /> {o.feed}
                  </td>
                  <td className={`${s.r} num mono`}>{o.answer ? fmtDecimal(o.answer, o.feed.startsWith('QIE') ? 4 : 2) : '—'}</td>
                  <td className={`${s.r} num mono ${o.stale ? 'noise' : 'muted'}`} title={o.stale ? 'Older than 6 h: Verum falls back to the explorer price' : undefined}>
                    {fmtAge(o.age_seconds)}
                    {o.stale ? ' · stale' : ''}
                  </td>
                </tr>
              ))
            : Array.from({ length: 7 }, (_, i) => (
                <tr key={i}>
                  <td colSpan={3}>
                    <Skeleton h={14} />
                  </td>
                </tr>
              ))}
        </tbody>
      </table>
      {p && <p className={`${s.oracleNote} muted`}>Read by the worker every 10 min · as of {fmtAge(ageOf(p.as_of))} ago</p>}
    </div>
  );
};

const LatestSeals = () => {
  const seals = useLatestSeals(6);
  if (seals.isError) return <ErrorNote error={seals.error} what="the latest Seals" />;
  if (!seals.data) {
    return (
      <ul className={s.sealList}>
        {[0, 1, 2].map((i) => (
          <li key={i}>
            <Skeleton h={56} />
          </li>
        ))}
      </ul>
    );
  }
  if (!seals.data.data.length) {
    return <Empty>The first Seals are written the day after a project registers on the mainnet registry, at 00:05 UTC.</Empty>;
  }
  return (
    <ul className={s.sealList}>
      {seals.data.data.map((x) => (
        <li key={`${x.slug}-${x.period_end}`}>
          <SealStamp date={x.period_end} hash={x.metrics_hash} size={48} />
          <div className={s.sealText}>
            <Link to={`/p/${x.slug}`} className={s.sealName}>
              {x.name}
            </Link>
            <span className="muted mono">{fmtDay(x.period_end)}</span>
          </div>
          <div className={`${s.sealNums} num`}>
            <span className="verum">{fmtInt(x.organic_wallets)}</span>
            <span className="muted"> / {fmtInt(x.raw_wallets)} wallets · {fmtInt(x.tx_count)} txs</span>
          </div>
          <TxLink hash={x.tx_hash} base={REGISTRY?.explorer} />
        </li>
      ))}
    </ul>
  );
};

const Sealed = () => (
  <section className={s.section} aria-labelledby="sec-2" data-reveal-group data-scene-key>
    <Rule id="sec-2">Sealed</Rule>
    <div className={s.sectionGrid}>
      <div className={s.copy} data-reveal>
        <h2 className={`${s.h2} display`}>Sealed on-chain.</h2>
        <p className="muted">
          Once a day Verum hashes each project’s numbers and writes the hash to its registry contract on QIE mainnet: a
          Seal. Anyone can fetch the payload, hash it in the browser and check it against the chain.
        </p>
        <div className={`${s.seals} slab`} data-lenis-prevent>
          <LatestSeals />
        </div>
      </div>
      <OracleHealth />
    </div>
  </section>
);

const ForBuilders = () => {
  const { copied, copy } = useCopy();
  const snippet = badgeMarkdown('your-project');
  return (
    <section className={s.section} aria-labelledby="sec-3" data-reveal-group>
      <Rule id="sec-3">For builders and judges</Rule>
      <div className={s.three}>
        <div className="panel" data-reveal data-float>
          <h3 className={s.h3}>Builders</h3>
          <p className="muted">
            Set three milestones. Your 90-day clock starts the day you register or claim your page (never before the winners’ date). Each
            one is marked on-chain the day you cross it.
          </p>
          <Link to="/register" className={s.panelLink}>
            Register your project →
          </Link>
        </div>
        <div className="panel" data-reveal data-float>
          <h3 className={s.h3}>Judges</h3>
          <p className="muted">One link per project: Recorded vs Verum, retention, flags with reasons and the Seals behind them.</p>
          <Link to="/explore" className={s.panelLink}>
            Open the leaderboard →
          </Link>
        </div>
        <div className="panel" data-reveal data-float>
          <h3 className={s.h3}>Developers</h3>
          <p className="muted">A public JSON API and a README badge.</p>
          <div className={s.snippet}>
            <code className="mono" data-lenis-prevent-horizontal>
              {snippet}
            </code>
            <button type="button" className="btn btn-sm" onClick={() => void copy(snippet)}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <Link to="/api-docs" className={s.panelLink}>
            API docs →
          </Link>
        </div>
      </div>
    </section>
  );
};

/** GSAP + ScrollTrigger + Lenis, fetched after idle so they never compete with the hero (§7.1). */
const useLandingMotion = (root: RefObject<HTMLDivElement | null>) => {
  useEffect(() => {
    if (prefersReducedMotion() || !root.current) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    const cancelIdle = whenIdle(
      () =>
        void import('../motion/landing').then(({ startLandingMotion }) => {
          if (!cancelled && root.current) stop = startLandingMotion(root.current);
        }),
    );
    return () => {
      cancelled = true;
      cancelIdle();
      stop?.();
    };
  }, [root]);
};

export const Landing = () => {
  useDocumentTitle('Verum · What’s real on QIE');
  const root = useRef<HTMLDivElement>(null);
  useLandingMotion(root);
  // The Line on the landing scene: chain-wide real-activity share (§7.4).
  const share = usePulse().data?.data.real_share ?? null;
  const seals = useLatestSeals(6).data?.data;
  return (
    <div className="page" ref={root}>
      <SceneBackdrop variant="landing" line={share} seals={seals} />
      <section className={s.hero}>
        <h1 className={`${s.h1} display`}>Real users, on the record.</h1>
        <p className={s.sub}>Paste any QIE contract. See what’s recorded, what’s real, and what’s sealed on-chain.</p>
        <Omnibox autoFocus />
        <LiveStrip />
        <div className={s.ctas}>
          <Link to="/register" className="btn btn-primary">
            Register your project
          </Link>
          <Link to="/explore" className="btn">
            Explore leaderboard
          </Link>
        </div>
      </section>
      <RecordedVsVerum />
      <Sealed />
      <ForBuilders />
    </div>
  );
};
