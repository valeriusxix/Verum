import { Suspense, lazy, useEffect, useRef, type ReactNode } from 'react';
import { Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Landing } from './pages/Landing';

// The landing page ships in the initial bundle; every app route is its own lazy chunk (§7.1 budget).
const Explore = lazy(() => import('./pages/Explore'));
const Project = lazy(() => import('./pages/Project'));
const Peek = lazy(() => import('./pages/Peek'));
const ApiDocs = lazy(() => import('./pages/ApiDocs'));
const Register = lazy(() => import('./pages/Register'));
const NotFound = lazy(() => import('./pages/NotFound'));

const RouteFallback = () => (
  <div className="page" style={{ paddingTop: 48 }} aria-busy="true">
    <span className="skeleton" style={{ width: 280, height: 44 }} />
  </div>
);

/** Scroll position per history entry (location.key), for Back / Forward. */
const scrollPositions = new Map<string, number>();

/**
 * New page (link, form): start at the top. Back / Forward (POP): return to where that page was. The
 * page's data and lazy chunk may still be loading, so the restore retries until the document is tall
 * enough, for up to 1.5 s, and gives up as soon as the user scrolls.
 */
const ScrollManager = () => {
  const location = useLocation();
  const navType = useNavigationType();

  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  }, []);

  // Saved while rendering the NEW location, before React swaps the page: window.scrollY is still the
  // old page's position here (once the shorter new page is in, the browser clamps it).
  const prevKey = useRef(location.key);
  if (prevKey.current !== location.key) {
    scrollPositions.set(prevKey.current, window.scrollY);
    prevKey.current = location.key;
  }

  useEffect(() => {
    const target = navType === 'POP' ? (scrollPositions.get(location.key) ?? 0) : 0;
    if (target === 0) {
      window.scrollTo(0, 0);
      return;
    }
    let raf = 0;
    let cancelled = false;
    const until = performance.now() + 1500;
    const stop = () => {
      cancelled = true;
    };
    window.addEventListener('wheel', stop, { passive: true, once: true });
    window.addEventListener('touchstart', stop, { passive: true, once: true });
    window.addEventListener('keydown', stop, { once: true });
    const tryRestore = () => {
      if (cancelled) return;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo(0, Math.min(target, max));
      if (max < target && performance.now() < until) raf = requestAnimationFrame(tryRestore);
    };
    tryRestore();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
    };
  }, [location.key, navType]);
  return null;
};

const Page = ({ children }: { children: ReactNode }) => (
  <Layout>
    <Suspense fallback={<RouteFallback />}>{children}</Suspense>
  </Layout>
);

export function App() {
  return (
    <>
      <ScrollManager />
      <Routes>
        <Route
          path="/"
          element={
            <Layout searchFirst>
              <Landing />
            </Layout>
          }
        />
        <Route path="/explore" element={<Page><Explore /></Page>} />
        <Route path="/p/:slug" element={<Page><Project /></Page>} />
        <Route path="/peek/:address" element={<Page><Peek /></Page>} />
        <Route path="/api-docs" element={<Page><ApiDocs /></Page>} />
        <Route path="/register" element={<Page><Register /></Page>} />
        <Route path="/claim/:slug" element={<Page><Register /></Page>} />
        <Route path="*" element={<Page><NotFound /></Page>} />
      </Routes>
    </>
  );
}
