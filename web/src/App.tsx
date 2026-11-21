import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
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

const ScrollToTop = () => {
  const { pathname } = useLocation();
  // Block body: recent Chromium returns a Promise from scrollTo, which React would take as a cleanup.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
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
      <ScrollToTop />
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
