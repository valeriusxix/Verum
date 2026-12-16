/**
 * `/peek/:address` (§7.6): client-side, explorer calls straight from the browser, last 10k txs,
 * Recorded (raw) metrics only. Nothing here is called "Verum" or organic: it hasn't passed the filter.
 */
import { LABELS, PEEK_TX_LIMIT, normalizeQieAddress } from '@verum/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Address, ErrorNote, ExtIcon, Rule, Skeleton } from '../components/bits';
import { Omnibox } from '../components/Omnibox';
import { WalletsChart } from '../components/WalletsChart';
import { api } from '../lib/api';
import { explorerAddress } from '../lib/env';
import { checksum, fmtDecimal, fmtInt, fmtPct, shortAddress } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { methodLabel, useMethodNames } from '../lib/methods';
import { peekMetrics, usePeek } from '../lib/peek';
import ps from './Project.module.css';
import s from './Peek.module.css';

const Stat = ({ label, value, sub, title }: { label: string; value: string; sub?: string; title?: string }) => (
  <div className={`${ps.kpi} glass`} title={title}>
    <div className={ps.kpiLabel}>{label}</div>
    <div className={`${ps.kpiValue} display num recorded`}>{value}</div>
    {sub && <div className={`${ps.kpiSub} num`}>{sub}</div>}
  </div>
);

const PeekBody = ({ address }: { address: `0x${string}` }) => {
  const peek = usePeek(address);
  const indexed = useQuery({ queryKey: ['contract', address], queryFn: ({ signal }) => api.contract(address, signal), retry: false });
  const m = useMemo(() => peekMetrics(peek.rows), [peek.rows]);
  const project = indexed.data?.data.project;
  const names = useMethodNames(peek.info?.isVerified ? [address] : []);
  const lowerBound = (windowDays: number) => peek.capped && m.oldest !== null && Date.now() / 1000 - m.oldest < windowDays * 86_400;
  const bound = (n: number, days: number) => `${lowerBound(days) ? '≥ ' : ''}${fmtInt(n)}`;

  return (
    <>
      <div className={s.banner} role="note">
        <div>
          <strong>Preview. </strong>Register to unlock organic filtering, history and on-chain proof.
        </div>
        <Link to="/register" className="btn btn-primary btn-sm">
          Register
        </Link>
      </div>

      {project && (
        <p className={s.indexed}>
          This contract is indexed as part of <Link to={`/p/${project.slug}`}>{project.name}</Link>: full dashboard with {LABELS.organic}{' '}
          numbers →
        </p>
      )}

      <header className={ps.header}>
        <div className={ps.titleBlock}>
          <span className={`chip ${s.previewChip}`}>Preview — last 10k txs</span>
          <h1 className={`${ps.h1} display`}>{peek.info?.name ?? shortAddress(address)}</h1>
          <div className={ps.meta}>
            <Address address={address} full />
            <a href={explorerAddress(checksum(address))} target="_blank" rel="noreferrer" className={ps.metaLink}>
              Explorer <ExtIcon />
            </a>
            {peek.info && (
              <>
                {peek.info.isContract !== null && <span className="chip">{peek.info.isContract ? 'contract' : peek.info.unknown ? 'no activity' : 'wallet'}</span>}
                {peek.info.isContract && <span className="chip">{peek.info.isVerified ? 'verified source' : 'unverified source'}</span>}
                {peek.info.creator && (
                  <span className="muted">
                    creator <Address address={peek.info.creator} link />
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {peek.info?.unknown && (
        <p className={`${s.note} muted`}>The QIE explorer has never seen this address: no contract and no transactions yet.</p>
      )}
      {peek.info && peek.info.isContract === false && !peek.info.unknown && (
        <p className={`${s.note} muted`}>This address is a wallet, not a contract. Peek counts calls into an address, so expect few or none.</p>
      )}

      <div className={s.progress} role="status">
        {peek.error ? (
          <ErrorNote error={new Error(peek.error)} what="explorer data" />
        ) : (
          <>
            <span className="muted">
              {peek.done
                ? `Read ${fmtInt(m.txs)} ${m.txs === 1 ? 'call' : 'calls'}${peek.capped ? ` (newest ${fmtInt(PEEK_TX_LIMIT)} txs)` : ''}`
                : `Reading from the explorer… ${fmtInt(m.txs)} calls so far`}
              {peek.info?.totalTxs !== null && peek.info?.totalTxs !== undefined && ` · explorer counts ${fmtInt(peek.info.totalTxs)} ${peek.info.totalTxs === 1 ? 'tx' : 'txs'} all-time`}
            </span>
            {!peek.done && (
              <div className={ps.syncTrack}>
                <div className={ps.syncFill} style={{ width: `${(peek.pagesLoaded / (PEEK_TX_LIMIT / 1000)) * 100}%` }} />
              </div>
            )}
          </>
        )}
      </div>

      <div className={`${ps.kpis} ${s.kpis}`}>
        {peek.pagesLoaded === 0 && !peek.error ? (
          Array.from({ length: 6 }, (_, i) => (
            <div key={i} className={`${ps.kpi} glass`}>
              <Skeleton w={90} h={12} />
              <Skeleton w={80} h={44} />
            </div>
          ))
        ) : (
          <>
            <Stat label={`${LABELS.raw} WAU`} value={bound(m.wau, 7)} sub={`DAU ${bound(m.dau, 1)} · MAU ${bound(m.mau, 30)}`} title="Unique senders calling this address in the last 1 / 7 / 30 days (raw, unfiltered)" />
            <Stat label="Wallets" value={fmtInt(m.wallets)} sub="unique senders in the window" />
            <Stat label="Txs" value={fmtInt(m.txs)} sub={`${fmtPct(m.successRate)} success`} />
            <Stat label="QIE in" value={fmtDecimal(m.qieVolume, 0)} sub="native value of successful calls" />
            <Stat label="Top-10 share" value={fmtPct(m.top10Share)} sub="of txs from the 10 busiest wallets" />
            <Stat
              label="Window"
              value={m.oldest !== null && m.newest !== null ? `${Math.max(1, Math.round((m.newest - m.oldest) / 86_400))} d` : '—'}
              sub={m.oldest !== null ? `since ${new Date(m.oldest * 1000).toISOString().slice(0, 10)}` : undefined}
            />
          </>
        )}
      </div>

      <Rule>{LABELS.raw} only</Rule>
      <section className={`${ps.section} panel`} aria-labelledby="peek-chart">
        <div className={ps.sectionHead}>
          <h2 id="peek-chart" className={ps.h2}>
            Daily wallets
          </h2>
          <span className="muted mono">no organic filter in preview</span>
        </div>
        {m.daily.length ? <WalletsChart rows={m.daily} recordedOnly loading={!peek.done} /> : peek.done ? <p className="muted">No calls found.</p> : <Skeleton h={316} />}
      </section>

      {m.topMethods.length > 0 && (
        <section className={`${ps.section} panel`} aria-labelledby="peek-methods">
          <div className={ps.sectionHead}>
            <h2 id="peek-methods" className={ps.h2}>
              Top methods
            </h2>
          </div>
          <ul className={ps.methods}>
            {m.topMethods.map((x) => {
              const l = methodLabel(x.method, names.data);
              return (
                <li key={x.method}>
                  <div className={ps.methodHead}>
                    <span className={l.decoded ? '' : 'mono muted'}>{l.name}</span>
                    <span className="num">{fmtInt(x.count)}</span>
                  </div>
                  <div className={ps.methodBar}>
                    <div style={{ width: `${(x.count / (m.topMethods[0]?.count ?? 1)) * 100}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
};

export default function Peek() {
  const { address: param = '' } = useParams();
  const address = normalizeQieAddress(param);
  useDocumentTitle(address ? `Peek ${shortAddress(address)} · Verum` : 'Peek · Verum');
  return (
    <div className="page">
      {address ? (
        <PeekBody key={address} address={address} />
      ) : (
        <div className={ps.notFound}>
          <h1 className={`${ps.h1} display`}>That isn’t an address</h1>
          <p className="muted">Peek takes a 0x… or qie1… address.</p>
          <Omnibox size="md" />
        </div>
      )}
    </div>
  );
}
