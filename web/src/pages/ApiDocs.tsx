/**
 * `/api-docs` (§7.6): endpoints, metric definitions, the Verum score formula, the badge URL format
 * and the data caveat. Every definition is rendered from packages/shared, so it can't drift from
 * what the worker computes.
 */
import {
  BADGE_METRICS,
  IMPLEMENTATION_NOTES,
  LABELS,
  METRIC_DEFINITIONS,
  NON_ORGANIC_FLAGS,
  SIGNER_SOURCES,
  VERUM_SCORE_FORMULA,
  WALLET_FLAGS,
  WALLET_FLAG_RULES,
} from '@verum/shared';
import { Rule } from '../components/bits';
import { API_URL, badgeMarkdown } from '../lib/env';
import { useCopy, useDocumentTitle } from '../lib/hooks';
import s from './ApiDocs.module.css';

const ENDPOINTS: [string, string][] = [
  ['GET /v1/projects?track=&sort=organic_wau|growth_7d|d7_retention|verum_score&limit=50&cursor=', 'Leaderboard. `limit` ≤ 100; `cursor` is opaque (take `next_cursor`).'],
  ['GET /v1/projects/:slug', 'Project, contracts (verification, ownership, sync) and headline stats.'],
  ['GET /v1/projects/:slug/metrics?range=7d|30d|90d|all', 'Daily rows: Recorded/Verum DAU, new/returning, txs, success, QIE/QUSDC/USD volume, day price and its source.'],
  ['GET /v1/projects/:slug/cohorts', 'Organic retention cohorts by first day: size, D1, D7, D30 (null until the window has passed).'],
  ['GET /v1/projects/:slug/flags?flag=team|bot|burst|fresh_single', 'Flagged wallets with the reason for each.'],
  ['GET /v1/projects/:slug/milestones', 'Up to three milestones with current value, progress and the 90-day clock.'],
  ['GET /v1/projects/:slug/snapshots', 'Seals: period_end, metrics_hash, tx_hash.'],
  ['GET /v1/projects/:slug/snapshots/:date', 'One Seal’s payload plus `canonical`, the exact string that was hashed.'],
  ['GET /v1/projects/:slug/sync', 'Backfill status and progress (cached 5 s).'],
  ['GET /v1/contracts/:address', 'Which project tracks a contract (`project: null` if none).'],
  ['GET /v1/projects/:slug/ownership-message?contract=', 'The exact EIP-191 text a contract’s creator signs to prove it belongs to the project.'],
  ['POST /v1/ownership-proofs', 'Body `{slug, contract, signature}`. Verified against the creator; never cached; 10 per minute per IP.'],
  ['GET /v1/chain/pulse', 'Today’s chain txs, real-activity share, QIE price and source, all 7 oracle feeds with age.'],
  ['GET /v1/seals/latest?limit=12', 'Newest on-chain Seals across all projects (max 50): date, hash, Seal tx, Verum/Recorded wallets and txs.'],
  ['GET /v1/chain/activity', 'Last 90 complete days of chain txs: total, known system (oracle bot) and real; plus bot-flagged wallets.'],
  ['GET /badge/:slug.svg?metric=', 'README badge (SVG, cached 10 min).'],
];

const Code = ({ children }: { children: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div className={s.code} data-lenis-prevent>
      <pre>
        <code>{children}</code>
      </pre>
      <button type="button" className="btn btn-sm" onClick={() => void copy(children)}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
};

/** Render `backticks` as inline code. */
const Md = ({ text }: { text: string }) => (
  <>
    {text.split(/(`[^`]+`)/).map((part, i) =>
      part.startsWith('`') && part.endsWith('`') ? (
        <code key={i} className={s.inline}>
          {part.slice(1, -1)}
        </code>
      ) : (
        <span key={i}>{part.replace(/\*([^*]+)\*/g, '$1')}</span>
      ),
    )}
  </>
);

export default function ApiDocs() {
  useDocumentTitle('API · Verum');
  return (
    <div className={`page ${s.wrap}`}>
      <header className={s.head}>
        <h1 className={`${s.h1} display`}>Public API</h1>
        <p className="muted">
          JSON, CORS open, read-only. Every response is <code className={s.inline}>{'{data, meta:{generated_at, price_source}}'}</code>.
          Errors are <code className={s.inline}>{'{error:{code, message, issues?}}'}</code> with 400, 404 or 500. Data is cached 60 s. The
          API only reads Postgres: the worker computes every number.
        </p>
        <p className={s.base}>
          Base URL <code className={s.inline}>{API_URL}</code>
        </p>
      </header>

      <section className={s.section}>
        <Rule>Endpoints</Rule>
        <div className={`${s.tableWrap} slab`} data-lenis-prevent>
          <table className={s.table}>
            <tbody>
              {ENDPOINTS.map(([path, what]) => (
                <tr key={path}>
                  <td className="mono">{path}</td>
                  <td>
                    <Md text={what} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Code>{`curl ${API_URL}/v1/projects?sort=verum_score&limit=10`}</Code>
      </section>

      <section className={s.section}>
        <Rule>Badge</Rule>
        <p>
          <code className={s.inline}>?metric=</code> takes {BADGE_METRICS.map((m, i) => (
            <span key={m}>
              <code className={s.inline}>{m}</code>
              {i < BADGE_METRICS.length - 1 ? ', ' : ''}
            </span>
          ))}
          . Default <code className={s.inline}>organic_wau</code>. A provisional score is always marked “provisional”. An unknown slug
          still returns a valid “not found” image (status 200), so READMEs never show a broken image.
        </p>
        <Code>{badgeMarkdown('<slug>')}</Code>
      </section>

      <section className={s.section}>
        <Rule>Metric definitions</Rule>
        <dl className={s.defs}>
          {METRIC_DEFINITIONS.map((d) => (
            <div key={d.id}>
              <dt>{d.label}</dt>
              <dd>
                <Md text={d.definition} />
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={s.section}>
        <Rule>Organic filter</Rule>
        <p>
          {LABELS.raw} numbers count every wallet. {LABELS.organic} numbers count organic wallets only: not {NON_ORGANIC_FLAGS.join(', not ')}.
          Both are always shown.
        </p>
        <dl className={s.defs}>
          {WALLET_FLAGS.map((f) => (
            <div key={f}>
              <dt className="mono">{f}</dt>
              <dd>{WALLET_FLAG_RULES[f]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={s.section}>
        <Rule>Gas-free users</Rule>
        <p>
          These contracts were read by hand. On their transactions the people named by the event count, not the wallet that paid the
          gas. The same event from any other contract is ignored.
        </p>
        <dl className={s.defs}>
          {SIGNER_SOURCES.map((x) => (
            <div key={`${x.contract}:${x.topic0}`}>
              <dt>
                {x.project} <span className="mono">{x.event.split('(')[0]}</span>
              </dt>
              <dd>
                {x.proof} <span className="mono">{x.contract}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={s.section}>
        <Rule>{LABELS.score}</Rule>
        <p className={`${s.formula} mono`}>{VERUM_SCORE_FORMULA}</p>
      </section>

      <section className={s.section}>
        <Rule>How the numbers are computed</Rule>
        <dl className={s.defs}>
          {IMPLEMENTATION_NOTES.map((n) => (
            <div key={n.id}>
              <dt className="mono">{n.id}</dt>
              <dd>{n.text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={s.section}>
        <Rule>Data caveat</Rule>
        <p>
          The QIE explorer reports that it hasn’t finished indexing historical blocks (<code className={s.inline}>indexed_blocks_ratio</code>{' '}
          0.98, checked 19 Nov 2026). Transactions in blocks it hasn’t indexed are missing from its API, and so from Verum.
        </p>
      </section>
    </div>
  );
}
