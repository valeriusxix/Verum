/**
 * Main chart (§7.6.3): Verum vs Recorded daily wallets (verdigris solid, ash dashed) over a tx-count
 * area. Custom SVG with d3-scale + d3-shape (§7.2). Axis ticks are ruler engravings (major/minor),
 * not gridlines (§7.3). Every chart has a "View as table" toggle (§7.7).
 */
import { LABELS, PRICE_SOURCE_LABELS, type DailyMetricDto } from '@verum/shared';
import { scaleLinear } from 'd3-scale';
import { area, curveMonotoneX, line } from 'd3-shape';
import { useId, useMemo, useState, type PointerEvent } from 'react';
import { DASH, fmtCompact, fmtDay, fmtInt, fmtPct, fmtUsd } from '../lib/format';
import { useElementWidth } from '../lib/hooks';
import s from './WalletsChart.module.css';

const H = 280;
const M = { top: 14, right: 46, bottom: 30, left: 46 };

interface Tick {
  i: number;
  label: string | null;
}

/** Major x ticks (labelled) and minor ones, counted back from the latest day. */
const xTicks = (days: string[]): { major: Tick[]; minor: number[] } => {
  const n = days.length;
  if (n === 0) return { major: [], minor: [] };
  if (n <= 120) {
    const step = n <= 10 ? 1 : n <= 45 ? 7 : 14;
    const major: Tick[] = [];
    for (let i = n - 1; i >= 0; i -= step) major.push({ i, label: fmtDay(days[i]!, 'short') });
    const minorStep = n <= 45 ? 1 : 7;
    const minor: number[] = [];
    for (let i = n - 1; i >= 0; i -= minorStep) minor.push(i);
    return { major: major.reverse(), minor };
  }
  // Long ranges: majors on month starts, every k months so ~8 labels fit; minors on other month starts.
  const starts = days.map((d, i) => ({ d, i })).filter(({ d }) => d.endsWith('-01'));
  const k = Math.max(1, Math.ceil(starts.length / 8));
  return {
    major: starts.filter((_, j) => j % k === 0).map(({ d, i }) => ({ i, label: fmtDay(d, 'month') })),
    minor: starts.map(({ i }) => i),
  };
};

/**
 * `recordedOnly`: Peek has no organic filter, so it must never draw (or label) a Verum line (§0).
 */
export const WalletsChart = ({ rows, loading, recordedOnly = false }: { rows: DailyMetricDto[]; loading?: boolean; recordedOnly?: boolean }) => {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const glowId = useId().replace(/:/g, '');

  const geo = useMemo(() => {
    const w = Math.max(width, 280);
    const n = rows.length;
    const x = scaleLinear()
      .domain(n > 1 ? [0, n - 1] : [-0.5, 0.5])
      .range([M.left, w - M.right]);
    const maxW = Math.max(1, ...rows.map((r) => r.raw_dau));
    const maxT = Math.max(1, ...rows.map((r) => r.tx_count));
    const yW = scaleLinear().domain([0, maxW]).nice(4).range([H - M.bottom, M.top]);
    const yT = scaleLinear().domain([0, maxT]).nice(4).range([H - M.bottom, M.top]);
    const curve = curveMonotoneX;
    const txArea = area<DailyMetricDto>()
      .x((_, i) => x(i))
      .y0(H - M.bottom)
      .y1((r) => yT(r.tx_count))
      .curve(curve)(rows);
    const raw = line<DailyMetricDto>()
      .x((_, i) => x(i))
      .y((r) => yW(r.raw_dau))
      .curve(curve)(rows);
    const organic = line<DailyMetricDto>()
      .x((_, i) => x(i))
      .y((r) => yW(r.organic_dau))
      .curve(curve)(rows);
    // Wallets and txs are counts: integer ticks only (a max of 1 gives 0 and 1, not 0, 0.2, …).
    const yMajor = yW.ticks(Math.min(4, maxW)).filter(Number.isInteger);
    const yStep = (yMajor[1] ?? yMajor[0] ?? 1) - (yMajor[0] ?? 0) || 1;
    const yMinor: number[] = [];
    const minorStep = yStep >= 4 ? yStep / 4 : yStep;
    for (let v = 0; v <= yW.domain()[1]!; v += minorStep) yMinor.push(v);
    return { w, x, yW, yT, txArea, raw, organic, yMajor, yMinor, tMajor: yT.ticks(Math.min(4, maxT)).filter(Number.isInteger), xt: xTicks(rows.map((r) => r.day)) };
  }, [rows, width]);

  const { w, x, yW, yT } = geo;
  const base = H - M.bottom;
  const hv = hover === null ? null : rows[hover];

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * (w - M.left - M.right) + M.left;
    const i = Math.round(x.invert(px));
    setHover(Math.max(0, Math.min(rows.length - 1, i)));
  };

  const last = rows.at(-1);
  const summary = last
    ? `Daily wallets, ${rows.length} days to ${last.day}. Latest day: ${recordedOnly ? '' : `${LABELS.organic} ${last.organic_dau}, `}${LABELS.raw} ${last.raw_dau}, ${last.tx_count} txs.`
    : 'No data';

  return (
    <figure className={s.fig}>
      <div className={s.legend}>
        {!recordedOnly && (
          <span className={s.key}>
            <svg width="18" height="8" aria-hidden="true">
              <path d="M1 4h16" stroke="var(--verdigris)" strokeWidth="2" />
            </svg>
            {LABELS.organic} wallets
          </span>
        )}
        <span className={s.key}>
          <svg width="18" height="8" aria-hidden="true">
            <path d="M1 4h16" stroke="var(--ash)" strokeWidth="1.5" strokeDasharray="3 3" />
          </svg>
          {LABELS.raw} wallets
        </span>
        <span className={s.key}>
          <span className={s.swatch} aria-hidden="true" />
          Txs (right axis)
        </span>
        <button type="button" className={`btn btn-sm btn-ghost ${s.toggle}`} onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? 'View as chart' : 'View as table'}
        </button>
      </div>

      {asTable ? (
        <div className={`${s.tableWrap} slab`} data-lenis-prevent tabIndex={0}>
          <table className={s.table}>
            <caption className="visually-hidden">{summary}</caption>
            <thead>
              <tr>
                <th scope="col">Day (UTC)</th>
                {!recordedOnly && <th scope="col">{LABELS.organic} DAU</th>}
                <th scope="col">{LABELS.raw} DAU</th>
                {!recordedOnly && <th scope="col">New</th>}
                {!recordedOnly && <th scope="col">Returning</th>}
                <th scope="col">Txs</th>
                <th scope="col">Success</th>
                {!recordedOnly && <th scope="col">USD volume</th>}
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.day}>
                  <td className="mono">{r.day}</td>
                  {!recordedOnly && <td className="num verum">{fmtInt(r.organic_dau)}</td>}
                  <td className="num recorded">{fmtInt(r.raw_dau)}</td>
                  {!recordedOnly && <td className="num">{fmtInt(r.new_wallets)}</td>}
                  {!recordedOnly && <td className="num">{fmtInt(r.returning_wallets)}</td>}
                  <td className="num">{fmtInt(r.tx_count)}</td>
                  <td className="num">{fmtPct(r.success_rate)}</td>
                  {!recordedOnly && (
                    <td className="num" title={r.price_source ? `${PRICE_SOURCE_LABELS[r.price_source]} (${r.price_day})` : 'No price for this day'}>
                      {fmtUsd(r.usd_volume)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={ref} className={s.plot} aria-busy={loading || undefined}>
          {width > 0 && rows.length > 0 && (
            <svg width={w} height={H} role="img" aria-label={summary} className={loading ? s.dim : undefined}>
              <defs>
                <filter id={glowId} x="-10%" y="-30%" width="120%" height="160%">
                  <feGaussianBlur stdDeviation="2.4" result="b" />
                  <feMerge>
                    <feMergeNode in="b" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {geo.txArea && <path d={geo.txArea} className={s.txArea} />}

              {/* left axis: wallets, ruler ticks */}
              <path d={`M${M.left} ${M.top}V${base}`} className={s.axis} />
              {geo.yMinor.map((v) => (
                <path key={`ym${v}`} d={`M${M.left - 3} ${yW(v)}H${M.left}`} className={s.tickMinor} />
              ))}
              {geo.yMajor.map((v) => (
                <g key={`yM${v}`}>
                  <path d={`M${M.left - 7} ${yW(v)}H${M.left}`} className={s.tickMajor} />
                  <text x={M.left - 11} y={yW(v)} dy="0.32em" textAnchor="end" className={s.label}>
                    {fmtCompact(v)}
                  </text>
                </g>
              ))}

              {/* right axis: txs */}
              <path d={`M${w - M.right} ${M.top}V${base}`} className={s.axis} />
              {geo.tMajor.map((v) => (
                <g key={`tM${v}`}>
                  <path d={`M${w - M.right} ${yT(v)}h5`} className={s.tickMinor} />
                  <text x={w - M.right + 9} y={yT(v)} dy="0.32em" className={`${s.label} ${s.labelDim}`}>
                    {fmtCompact(v)}
                  </text>
                </g>
              ))}

              {/* bottom axis: days */}
              <path d={`M${M.left} ${base}H${w - M.right}`} className={s.axis} />
              {geo.xt.minor.map((i) => (
                <path key={`xm${i}`} d={`M${x(i)} ${base}v3`} className={s.tickMinor} />
              ))}
              {geo.xt.major.map((t) => (
                <g key={`xM${t.i}`}>
                  <path d={`M${x(t.i)} ${base}v7`} className={s.tickMajor} />
                  {t.label && (
                    <text x={x(t.i)} y={base + 19} textAnchor="middle" className={s.label}>
                      {t.label}
                    </text>
                  )}
                </g>
              ))}

              {geo.raw && <path d={geo.raw} className={s.raw} />}
              {geo.organic && !recordedOnly && <path d={geo.organic} className={s.organic} filter={`url(#${glowId})`} />}

              {/* A line needs two points: mark each day when there are only a few. */}
              {rows.length <= 3 &&
                rows.map((r, i) => (
                  <g key={r.day} pointerEvents="none">
                    <circle cx={x(i)} cy={yW(r.raw_dau)} r="3" className={s.dotRaw} />
                    {!recordedOnly && <circle cx={x(i)} cy={yW(r.organic_dau)} r="3.5" className={s.dotOrganic} />}
                  </g>
                ))}

              {hv && hover !== null && (
                <g pointerEvents="none">
                  <path d={`M${x(hover)} ${M.top}V${base}`} className={s.cursor} />
                  <circle cx={x(hover)} cy={yW(hv.raw_dau)} r="3" className={s.dotRaw} />
                  {!recordedOnly && <circle cx={x(hover)} cy={yW(hv.organic_dau)} r="3.5" className={s.dotOrganic} />}
                </g>
              )}
              <rect
                x={M.left}
                y={M.top}
                width={Math.max(0, w - M.left - M.right)}
                height={base - M.top}
                fill="transparent"
                onPointerMove={onMove}
                onPointerLeave={() => setHover(null)}
              />
            </svg>
          )}
          {hv && hover !== null && (
            <div
              className={s.tip}
              style={{ left: Math.min(Math.max(x(hover), 90), w - 90), top: M.top }}
              role="status"
              aria-live="off"
            >
              <div className="mono">{fmtDay(hv.day)}</div>
              <div>
                {!recordedOnly && (
                  <>
                    <span className="verum num">{fmtInt(hv.organic_dau)}</span> {LABELS.organic} ·{' '}
                  </>
                )}
                <span className="recorded num">{fmtInt(hv.raw_dau)}</span> {LABELS.raw}
              </div>
              <div className="muted num">
                {fmtInt(hv.tx_count)} txs · {hv.success_rate === null ? DASH : fmtPct(hv.success_rate)} ok
              </div>
            </div>
          )}
          {width > 0 && rows.length === 0 && !loading && <p className={s.empty}>No activity in this range.</p>}
        </div>
      )}
    </figure>
  );
};
