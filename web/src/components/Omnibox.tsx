/**
 * Omnibox (§7.6): paste a contract address (0x… or qie1…) or type a project name.
 * Autocompletes from registered projects. An address goes to /p/:slug if indexed, otherwise
 * /peek/:address. Autofocus on desktop; first tab stop on the landing page (§7.7).
 */
import { normalizeQieAddress, type ProjectListItem } from '@verum/shared';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { shortAddress } from '../lib/format';
import { useProjects } from '../lib/queries';
import s from './Omnibox.module.css';

type Option = { kind: 'project'; project: ProjectListItem } | { kind: 'address'; address: `0x${string}` };

const MAX_SUGGESTIONS = 6;

const looksLikeAddress = (q: string) => /^(0x|qie1)/i.test(q.trim());

export const Omnibox = ({ autoFocus = false, size = 'lg' }: { autoFocus?: boolean; size?: 'lg' | 'md' }) => {
  const navigate = useNavigate();
  const projects = useProjects();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const errId = useId();

  useEffect(() => {
    // Autofocus on desktop only: on phones it would pop the keyboard over the page.
    if (autoFocus && window.matchMedia('(pointer: fine) and (min-width: 768px)').matches) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [autoFocus]);

  const options = useMemo<Option[]>(() => {
    const t = q.trim();
    if (!t) return [];
    if (looksLikeAddress(t)) {
      const a = normalizeQieAddress(t);
      return a ? [{ kind: 'address', address: a }] : [];
    }
    const needle = t.toLowerCase();
    const list = projects.data ?? [];
    const scored = list
      .map((p) => {
        const name = p.name.toLowerCase();
        const score = name.startsWith(needle) || p.slug.startsWith(needle) ? 0 : name.includes(needle) || p.slug.includes(needle) ? 1 : -1;
        return { p, score };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score || a.p.rank - b.p.rank)
      .slice(0, MAX_SUGGESTIONS);
    return scored.map(({ p }) => ({ kind: 'project', project: p }));
  }, [q, projects.data]);

  useEffect(() => {
    setActive(0);
  }, [q]);

  const goAddress = async (address: `0x${string}`) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.contract(address);
      navigate(r.data.project ? `/p/${r.data.project.slug}` : `/peek/${address}`);
    } catch {
      // The API is down: Peek still works, straight from the explorer.
      navigate(`/peek/${address}`);
    } finally {
      setBusy(false);
    }
  };

  const choose = (o: Option) => {
    setOpen(false);
    if (o.kind === 'project') navigate(`/p/${o.project.slug}`);
    else void goAddress(o.address);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const t = q.trim();
    if (!t) return;
    const o = options[active] ?? options[0];
    if (o) return choose(o);
    if (looksLikeAddress(t)) setError('That isn’t a valid address. Paste a 0x… (40 hex characters) or qie1… address.');
    else if (projects.isPending) setError('Still loading the project list. Try again in a moment, or paste a contract address.');
    else if (projects.isError) setError('Couldn’t load the project list, so names can’t be searched right now. Paste a contract address instead.');
    else setError(`No project matches “${t}”. Paste a contract address to peek at it.`);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!options.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  const showList = open && options.length > 0;
  const optId = (i: number) => `${listId}-opt-${i}`;

  return (
    <form className={`${s.box} ${size === 'md' ? s.md : ''}`} onSubmit={onSubmit} role="search">
      <label className="visually-hidden" htmlFor={`${listId}-input`}>
        Contract address or project name
      </label>
      <div className={s.field}>
        <svg className={s.icon} width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="m12.2 12.2 3.6 3.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          id={`${listId}-input`}
          className={`${s.input} mono`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setError(null);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          placeholder="Paste a 0x… / qie1… contract or type a project"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList ? optId(active) : undefined}
          aria-describedby={error ? errId : undefined}
          aria-invalid={error ? true : undefined}
        />
        <button type="submit" className={`btn ${s.go}`} disabled={busy}>
          {busy ? 'Looking up…' : 'Look up'}
        </button>
      </div>
      <ul id={listId} role="listbox" className={s.list} hidden={!showList}>
        {options.map((o, i) => (
          <li
            key={o.kind === 'project' ? o.project.slug : o.address}
            id={optId(i)}
            role="option"
            aria-selected={i === active}
            className={`${s.option} ${i === active ? s.optionActive : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              choose(o);
            }}
            onMouseEnter={() => setActive(i)}
          >
            {o.kind === 'project' ? (
              <>
                <span className={s.optName}>{o.project.name}</span>
                <span className={`${s.optMeta} mono`}>/p/{o.project.slug}</span>
                {!o.project.claimed && <span className={s.optTag}>unclaimed</span>}
              </>
            ) : (
              <>
                <span className={s.optName}>
                  Look up <span className="mono">{shortAddress(o.address)}</span>
                </span>
                <span className={`${s.optMeta} mono`}>dashboard if indexed, else peek</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p id={errId} className={s.error} role="alert">
          {error}
        </p>
      )}
    </form>
  );
};
