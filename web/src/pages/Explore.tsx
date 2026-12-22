/**
 * `/explore` Leaderboard (§7.6). Solid table (no blur): rank, project, track, Verum WAU, 7-day growth,
 * D7 retention, Verum score, claimed badge. Sort by any column, filter by track, search. Rows are
 * virtualized past 100. Mobile gets cards.
 */
import { LABELS, VERUM_SCORE_FORMULA, type ProjectListItem } from '@verum/shared';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ErrorNote, ProvisionalBadge, Skeleton } from '../components/bits';
import { DASH, fmtGrowth, fmtInt, fmtPct, fmtScore, trackLabel } from '../lib/format';
import { useDocumentTitle, useMediaQuery } from '../lib/hooks';
import { useProjects } from '../lib/queries';
import s from './Explore.module.css';

type SortKey = 'rank' | 'name' | 'track' | 'organic_wau' | 'growth_7d' | 'd7_retention' | 'verum_score' | 'claimed';
type Dir = 'asc' | 'desc';

const COLUMNS: { key: SortKey; label: string; numeric: boolean; title?: string }[] = [
  { key: 'rank', label: '#', numeric: true, title: 'Rank by Verum WAU' },
  { key: 'name', label: 'Project', numeric: false },
  { key: 'track', label: 'Track', numeric: false },
  { key: 'organic_wau', label: `${LABELS.organic} WAU`, numeric: true, title: 'Organic wallets active in the last 7 days. Recorded WAU below.' },
  { key: 'growth_7d', label: '7-day growth', numeric: true, title: 'Verum WAU vs the 7 days before' },
  { key: 'd7_retention', label: 'D7 retention', numeric: true, title: 'Share of organic cohorts active again on days 7–13 (last 30 days)' },
  { key: 'verum_score', label: LABELS.score, numeric: true, title: VERUM_SCORE_FORMULA },
  { key: 'claimed', label: 'Status', numeric: false },
];

const VIRTUALIZE_AFTER = 100;
const ROW_H = 56;
const OVERSCAN = 12;

const value = (p: ProjectListItem, k: SortKey): number | string | null => {
  switch (k) {
    case 'name':
      return p.name.toLowerCase();
    case 'claimed':
      return p.claimed ? 1 : 0;
    default:
      return p[k];
  }
};

/** Nulls always sort last, in both directions. */
const sortRows = (rows: ProjectListItem[], key: SortKey, dir: Dir) =>
  [...rows].sort((a, b) => {
    const va = value(a, key);
    const vb = value(b, key);
    if (va === null && vb === null) return a.rank - b.rank;
    if (va === null) return 1;
    if (vb === null) return -1;
    const c = va < vb ? -1 : va > vb ? 1 : 0;
    return (dir === 'asc' ? c : -c) || a.rank - b.rank;
  });

/** Window-scroll virtualization for a table body of fixed-height rows. */
const useWindowedRows = (count: number, enabled: boolean, anchor: RefObject<HTMLElement | null>) => {
  const [range, setRange] = useState({ start: 0, end: Math.min(count, 40) });
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      const el = anchor.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const y = window.scrollY - top;
      const start = Math.max(0, Math.floor(y / ROW_H) - OVERSCAN);
      const end = Math.min(count, Math.ceil((y + window.innerHeight) / ROW_H) + OVERSCAN);
      setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [count, enabled, anchor]);
  return enabled ? range : { start: 0, end: count };
};

const Status = ({ p }: { p: ProjectListItem }) =>
  p.claimed ? (
    p.owner_verified ? (
      <span
        className="chip chip-verum"
        title="The project’s wallet deployed or owns every contract listed, or their deployer signed a proof for it. Verum doesn’t check names or links."
      >
        Claimed
      </span>
    ) : (
      <span
        className="chip chip-noise"
        title="Claimed, but the owner neither deployed every contract listed nor owns it on-chain, and no deployer has signed a proof yet."
      >
        Claimed · unverified
      </span>
    )
  ) : (
    <Link to={`/claim/${p.slug}`} className={s.claim}>
      Unclaimed — is this yours?
    </Link>
  );

const Score = ({ p }: { p: ProjectListItem }) => (
  <span className={s.score}>
    <span className="num">{fmtScore(p.verum_score)}</span>
    {p.score_provisional && <ProvisionalBadge compact />}
  </span>
);

const Wau = ({ p }: { p: ProjectListItem }) => (
  <span className={s.wau}>
    <span className="num verum">{fmtInt(p.organic_wau)}</span>
    <span className="num recorded" title={`${LABELS.raw} WAU`}>
      {p.raw_wau === null ? DASH : `${fmtInt(p.raw_wau)} rec.`}
    </span>
  </span>
);

export default function Explore() {
  useDocumentTitle('Explore · Verum');
  const projects = useProjects();
  const isMobile = useMediaQuery('(max-width: 720px)');
  const [sort, setSort] = useState<{ key: SortKey; dir: Dir }>({ key: 'organic_wau', dir: 'desc' });
  const [q, setQ] = useState('');
  const [track, setTrack] = useState<string>('all');
  const [cardLimit, setCardLimit] = useState(50);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const tracks = useMemo(() => {
    const set = new Set<number>();
    let none = false;
    for (const p of projects.data ?? []) {
      if (p.track === null) none = true;
      else set.add(p.track);
    }
    return { list: [...set].sort((a, b) => a - b), none };
  }, [projects.data]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = (projects.data ?? []).filter(
      (p) =>
        (track === 'all' || (track === 'none' ? p.track === null : String(p.track) === track)) &&
        (!needle || p.name.toLowerCase().includes(needle) || p.slug.includes(needle)),
    );
    return sortRows(filtered, sort.key, sort.dir);
  }, [projects.data, q, track, sort]);

  const virtual = !isMobile && rows.length > VIRTUALIZE_AFTER;
  const { start, end } = useWindowedRows(rows.length, virtual, bodyRef);

  const toggleSort = (key: SortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, dir: cur.dir === 'desc' ? 'asc' : 'desc' }
        : { key, dir: key === 'name' || key === 'track' || key === 'rank' ? 'asc' : 'desc' },
    );

  const total = projects.data?.length ?? 0;

  return (
    <div className="page">
      <header className={s.head}>
        <div>
          <h1 className={`${s.h1} display`}>Leaderboard</h1>
          <p className="muted">
            Every project Verum indexes on QIE mainnet, ranked by organic weekly wallets. Unclaimed pages are pre-indexed; only the wallet
            that deployed a page’s contracts, or owns them on-chain, can claim it.
          </p>
        </div>
        <div className={s.controls}>
          <label className="visually-hidden" htmlFor="explore-search">
            Search projects
          </label>
          <input
            id="explore-search"
            className="input"
            type="search"
            placeholder="Search projects"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <label className="visually-hidden" htmlFor="explore-track">
            Filter by track
          </label>
          <select id="explore-track" className={`input ${s.select}`} value={track} onChange={(e) => setTrack(e.target.value)}>
            <option value="all">All tracks</option>
            {tracks.list.map((t) => (
              <option key={t} value={String(t)}>
                {trackLabel(t)}
              </option>
            ))}
            {tracks.none && <option value="none">No track</option>}
          </select>
          {isMobile && (
            <>
              <label className="visually-hidden" htmlFor="explore-sort">
                Sort by
              </label>
              <select
                id="explore-sort"
                className={`input ${s.select}`}
                value={`${sort.key}:${sort.dir}`}
                onChange={(e) => {
                  const [key, dir] = e.target.value.split(':') as [SortKey, Dir];
                  setSort({ key, dir });
                }}
              >
                {COLUMNS.filter((c) => c.key !== 'rank').flatMap((c) => [
                  <option key={`${c.key}:desc`} value={`${c.key}:desc`}>
                    {c.label} ↓
                  </option>,
                  <option key={`${c.key}:asc`} value={`${c.key}:asc`}>
                    {c.label} ↑
                  </option>,
                ])}
              </select>
            </>
          )}
        </div>
      </header>

      {projects.isError ? (
        <ErrorNote error={projects.error} what="the leaderboard" />
      ) : isMobile ? (
        <ul className={s.cards}>
          {projects.isPending
            ? Array.from({ length: 4 }, (_, i) => (
                <li key={i} className={`${s.card} slab`}>
                  <Skeleton h={88} />
                </li>
              ))
            : rows.slice(0, cardLimit).map((p) => (
                <li key={p.slug} className={`${s.card} slab`}>
                  <div className={s.cardHead}>
                    <span className="muted num mono" title="Rank by Verum WAU">
                      #{p.rank}
                    </span>
                    <Link to={`/p/${p.slug}`} className={s.name}>
                      {p.name}
                    </Link>
                    {p.track !== null && <span className="muted">{trackLabel(p.track)}</span>}
                  </div>
                  <dl className={s.cardStats}>
                    <div>
                      <dt>{LABELS.organic} WAU</dt>
                      <dd>
                        <Wau p={p} />
                      </dd>
                    </div>
                    <div>
                      <dt>7-day</dt>
                      <dd className="num">{fmtGrowth(p.growth_7d)}</dd>
                    </div>
                    <div>
                      <dt>D7</dt>
                      <dd className="num">{fmtPct(p.d7_retention)}</dd>
                    </div>
                    <div>
                      <dt>Score</dt>
                      <dd>
                        <Score p={p} />
                      </dd>
                    </div>
                  </dl>
                  <Status p={p} />
                </li>
              ))}
          {!projects.isPending && rows.length === 0 && (
            <li>
              <Empty>{total === 0 ? 'No projects indexed yet.' : 'No projects match.'}</Empty>
            </li>
          )}
          {!projects.isPending && rows.length > cardLimit && (
            <li>
              <button type="button" className="btn" onClick={() => setCardLimit((n) => n + 50)}>
                Show {Math.min(50, rows.length - cardLimit)} more
              </button>
            </li>
          )}
        </ul>
      ) : (
        <div className={`${s.tableWrap} slab`} data-lenis-prevent-horizontal>
          <table className={s.table}>
            <caption className="visually-hidden">
              Projects ranked by {COLUMNS.find((c) => c.key === sort.key)?.label}, {sort.dir === 'desc' ? 'descending' : 'ascending'}
            </caption>
            <thead>
              <tr>
                {COLUMNS.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    className={`${c.numeric ? s.numCol : ''} ${s[`col_${c.key}`] ?? ''}`}
                    aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  >
                    <button type="button" className={s.sortBtn} onClick={() => toggleSort(c.key)} title={c.title}>
                      {c.label}
                      <span className={s.arrow} aria-hidden="true">
                        {sort.key === c.key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}
                      </span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={bodyRef}>
              {projects.isPending &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={i}>
                    <td colSpan={COLUMNS.length}>
                      <Skeleton h={18} />
                    </td>
                  </tr>
                ))}
              {start > 0 && <tr style={{ height: start * ROW_H }} aria-hidden="true" />}
              {rows.slice(start, end).map((p) => (
                <tr key={p.slug}>
                  <td className={`${s.numCol} muted num mono`} title="Rank by Verum WAU">
                    {p.rank}
                  </td>
                  <td>
                    <Link to={`/p/${p.slug}`} className={s.name}>
                      {p.name}
                    </Link>
                    <span className={`${s.slug} mono`}>
                      {p.slug} · {p.contracts} {p.contracts === 1 ? 'contract' : 'contracts'}
                    </span>
                  </td>
                  <td className="muted">{trackLabel(p.track)}</td>
                  <td className={s.numCol}>
                    <Wau p={p} />
                  </td>
                  <td className={`${s.numCol} num`}>{fmtGrowth(p.growth_7d)}</td>
                  <td className={`${s.numCol} num`}>{fmtPct(p.d7_retention)}</td>
                  <td className={s.numCol}>
                    <Score p={p} />
                  </td>
                  <td>
                    <Status p={p} />
                  </td>
                </tr>
              ))}
              {end < rows.length && <tr style={{ height: (rows.length - end) * ROW_H }} aria-hidden="true" />}
            </tbody>
          </table>
          {!projects.isPending && rows.length === 0 && (
            <div className={s.none}>
              <Empty>{total === 0 ? 'No projects indexed yet.' : 'No projects match.'}</Empty>
            </div>
          )}
        </div>
      )}
      {!projects.isPending && total > 0 && (
        <p className={`${s.foot} muted`}>
          {rows.length === total ? `${fmtInt(total)} projects` : `${fmtInt(rows.length)} of ${fmtInt(total)} projects`} · Verum
          score = {VERUM_SCORE_FORMULA}
        </p>
      )}
    </div>
  );
}
