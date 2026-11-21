import type { ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { REGISTRY, REPO_URL } from '../lib/env';
import { Address, ExtIcon, Mark, Wordmark } from './bits';
import s from './Layout.module.css';

const Header = () => (
  <header className={s.header}>
    <div className={`page ${s.headerInner}`}>
      <Link to="/" className={s.brand} aria-label="Verum home">
        <Mark size={18} className={s.brandMark} />
        <Wordmark />
      </Link>
      <nav className={s.nav} aria-label="Main">
        <NavLink to="/explore" className={({ isActive }) => `${s.navLink} ${isActive ? s.active : ''}`}>
          Explore
        </NavLink>
        <NavLink to="/api-docs" className={({ isActive }) => `${s.navLink} ${isActive ? s.active : ''}`}>
          API
        </NavLink>
        <Link to="/register" className={`btn btn-sm ${s.registerBtn}`}>
          Register
        </Link>
      </nav>
    </div>
  </header>
);

const Footer = () => (
  <footer className={s.footer}>
    <div className={`page ${s.footerInner}`}>
      <div className={s.footerBrand}>
        <Wordmark />
        <p className="muted">What’s real on QIE.</p>
      </div>
      <dl className={s.footerMeta}>
        <div>
          <dt>Registry</dt>
          <dd>
            {REGISTRY ? (
              <>
                <Address address={REGISTRY.address} />
                <a href={`${REGISTRY.explorer}/address/${REGISTRY.address}`} target="_blank" rel="noreferrer" className={s.footLink}>
                  {REGISTRY.network === 'mainnet' ? 'QIE mainnet' : 'QIE testnet'} <ExtIcon />
                </a>
                {REGISTRY.network === 'testnet' && <span className="muted"> · mainnet deploy 24 Nov</span>}
              </>
            ) : (
              <span className="muted">not deployed</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Developers</dt>
          <dd>
            <Link to="/api-docs" className={s.footLink}>
              API docs
            </Link>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className={s.footLink}>
              GitHub <ExtIcon />
            </a>
          </dd>
        </div>
      </dl>
    </div>
  </footer>
);

/**
 * `searchFirst`: on the landing page the omnibox must be the first tab stop (§7.7), so <main>
 * comes before the header in the DOM and the header is moved to the top with CSS order.
 */
export const Layout = ({ children, searchFirst = false }: { children: ReactNode; searchFirst?: boolean }) => {
  const { pathname } = useLocation();
  return (
    <div className={s.shell}>
      {!searchFirst && <Header />}
      <main id="main" className={s.main} key={pathname}>
        {children}
      </main>
      {searchFirst && (
        <div className={s.headerFirst}>
          <Header />
        </div>
      )}
      <Footer />
    </div>
  );
};
