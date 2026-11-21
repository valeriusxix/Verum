/**
 * Small shared pieces: addresses, times, the mark, section rules, badges, skeletons, errors.
 */
import type { ReactNode } from 'react';
import { ApiRequestError } from '../lib/api';
import { explorerAddress, explorerTx } from '../lib/env';
import { checksum, fmtLocal, fmtUtc, shortAddress, shortHash } from '../lib/format';
import { useCopy } from '../lib/hooks';
import s from './bits.module.css';

/** The mark: a thin horizontal line with a small notch, the line a measurement is read against (§0). */
export const Mark = ({ size = 20, className }: { size?: number; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className={className}>
    <path
      d="M1.5 9.5h5.1L8 7l1.4 2.5h5.1"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  </svg>
);

export const Wordmark = ({ className }: { className?: string }) => (
  <span className={`${s.wordmark} ${className ?? ''}`}>VERUM</span>
);

/** Engraved section label: — RECORDED · VERUM · SEALED — */
export const Rule = ({ children, as: Tag = 'h2', id }: { children: ReactNode; as?: 'h2' | 'h3' | 'div'; id?: string }) => (
  <Tag className={s.rule} id={id}>
    <span>{children}</span>
  </Tag>
);

/** Checksummed, truncated address; click copies the full address (§12). */
export const Address = ({ address, link = false, full = false }: { address: string; link?: boolean; full?: boolean }) => {
  const { copied, copy } = useCopy();
  const cs = checksum(address);
  return (
    <span className={s.address}>
      <button
        type="button"
        className={`${s.addressBtn} mono`}
        title={copied ? 'Copied' : `${cs} · click to copy`}
        onClick={() => void copy(cs)}
      >
        {full ? cs : shortAddress(address)}
        <span className={s.copied} aria-live="polite">
          {copied ? 'copied' : ''}
        </span>
      </button>
      {link && (
        <a className={s.ext} href={explorerAddress(cs)} target="_blank" rel="noreferrer" title="Open in QIE explorer">
          <ExtIcon />
          <span className="visually-hidden">Open {cs} in the QIE explorer</span>
        </a>
      )}
    </span>
  );
};

export const TxLink = ({ hash, base }: { hash: string; base?: string }) => (
  <a className={`${s.txLink} mono`} href={explorerTx(hash, base)} target="_blank" rel="noreferrer" title={hash}>
    {shortHash(hash)}
    <ExtIcon />
  </a>
);

export const ExtIcon = () => (
  <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" className={s.extIcon}>
    <path d="M4.5 2.5h-2v7h7v-2M7 2.5h2.5V5M9.5 2.5 5.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </svg>
);

/** Local time, with UTC on hover (§12). */
export const Time = ({ iso, withTime = true }: { iso: string; withTime?: boolean }) => (
  <time dateTime={iso} title={fmtUtc(iso)}>
    {fmtLocal(iso, withTime)}
  </time>
);

/**
 * A provisional score must always carry a visible badge, with the reason on hover (§5.3, Day 6 UI rule).
 */
export const PROVISIONAL_REASON =
  'Provisional: no cohort has completed its day 7–13 window yet, so D7 retention is unmeasured. ' +
  'The other three terms are rescaled to 0–100. This score can rank above a project whose D7 was measured.';

export const ProvisionalBadge = ({ compact = false }: { compact?: boolean }) => (
  <span className={`chip ${s.provisional}`} title={PROVISIONAL_REASON} tabIndex={0} aria-label={PROVISIONAL_REASON}>
    {compact ? 'prov.' : 'provisional'}
  </span>
);

export const Skeleton = ({ w = '100%', h = 16, className }: { w?: number | string; h?: number | string; className?: string }) => (
  <span className={`skeleton ${className ?? ''}`} style={{ width: w, height: h }} aria-hidden="true" />
);

export const ErrorNote = ({ error, what }: { error: unknown; what: string }) => {
  const msg =
    error instanceof ApiRequestError
      ? error.status === 0
        ? error.message
        : `${error.message} (${error.status})`
      : error instanceof Error
        ? error.message
        : 'Unknown error';
  return (
    <p className={s.error} role="alert">
      Couldn’t load {what}. {msg}
    </p>
  );
};

export const Empty = ({ children }: { children: ReactNode }) => <p className={s.empty}>{children}</p>;

/** Gold engraved stamp for a Seal: date + first 6 hash chars (§7.3). */
export const SealStamp = ({ date, hash, size = 56 }: { date: string; hash: string; size?: number }) => {
  const [, m, d] = date.split('-');
  const h = hash.replace(/^0x/, '').slice(0, 6);
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" className={s.stamp} role="img" aria-label={`Seal ${date}, hash ${h}`}>
      <circle cx="28" cy="28" r="26.5" fill="none" stroke="currentColor" strokeWidth="1" />
      <circle cx="28" cy="28" r="22" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="1 2.2" />
      <path d="M14 30h10.6L28 25.5l3.4 4.5H42" fill="none" stroke="currentColor" strokeWidth="1" />
      <text x="28" y="21" textAnchor="middle" className={s.stampDate}>
        {m}·{d}
      </text>
      <text x="28" y="40" textAnchor="middle" className={s.stampHash}>
        {h}
      </text>
    </svg>
  );
};
