/**
 * The 3D scene as a page backdrop (§7.4). WebGL enhances a page that already works:
 *  - The static SVG contour (generated at build time from the same data, `scene-fallback.svg`) is
 *    in place from the first paint, so the page looks intentional with or without WebGL.
 *  - three.js and the scene are fetched only after `requestIdleCallback` (or 1.5 s), and only when
 *    `sceneQuality()` allows it (WebGL2, not low-power, no reduced motion).
 *  - The loop stops while the tab is hidden or the canvas is offscreen; everything is disposed on
 *    unmount (route change).
 * This file is in the main bundle: keep it free of three.js imports.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { whenIdle } from '../lib/idle';
import { queryClient } from '../lib/queries';
import { prefersReducedMotion, sceneQuality } from './quality';
import type { SceneController } from './scene';
import s from './SceneBackdrop.module.css';

const activity = () =>
  queryClient.fetchQuery({ queryKey: ['chain-activity'], queryFn: ({ signal }) => api.activity(signal), staleTime: 10 * 60_000 });

export const SceneBackdrop = ({ variant, line }: { variant: 'landing' | 'project'; line: number | null }) => {
  const host = useRef<HTMLDivElement>(null);
  const ctrl = useRef<SceneController | null>(null);
  const [live, setLive] = useState(false);
  const lineRef = useRef(line);
  lineRef.current = line;

  useEffect(() => {
    const el = host.current;
    if (!el || prefersReducedMotion()) return;
    const ac = new AbortController();
    let visible = true;
    let onScreen = true;
    const sync = () => {
      const c = ctrl.current;
      if (!c) return;
      if (visible && onScreen) c.resume();
      else c.pause();
    };
    const onVisibility = () => {
      visible = !document.hidden;
      sync();
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      sync();
    });

    const cancelIdle = whenIdle(() => {
      const quality = sceneQuality();
      if (quality === 'off') return;
      void (async () => {
        try {
          const [{ createScene }, { startFeed }, act] = await Promise.all([
            import('./scene'),
            import('./feed'),
            activity().catch(() => null),
          ]);
          if (ac.signal.aborted) return;
          const c = await createScene(el, { variant, mobile: quality === 'mobile' });
          if (ac.signal.aborted) {
            c.dispose();
            return;
          }
          ctrl.current = c;
          c.setSeries(act?.data.days.map((d) => d.real_txs) ?? []);
          c.setLine(lineRef.current);
          io.observe(el);
          document.addEventListener('visibilitychange', onVisibility);
          visible = !document.hidden;
          sync();
          setLive(true);
          if (act) {
            startFeed({
              noise: new Set(act.data.system_addresses),
              bots: new Set(act.data.bot_wallets),
              onTx: (noise) => ctrl.current?.spawn(noise),
              active: () => visible && onScreen,
              signal: ac.signal,
            });
          }
        } catch {
          // WebGL failed (context lost, driver blocklist…): the static contour stays.
        }
      })();
    });

    return () => {
      ac.abort();
      cancelIdle();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      ctrl.current?.dispose();
      ctrl.current = null;
    };
  }, [variant]);

  useEffect(() => {
    ctrl.current?.setLine(line);
  }, [line]);

  return (
    <div className={`${s.backdrop} ${variant === 'landing' ? s.landing : s.project}`} aria-hidden="true" data-scene-layer>
      <img src="/scene-fallback.svg" alt="" className={`${s.fallback} ${live ? s.hidden : ''}`} decoding="async" />
      <div ref={host} className={`${s.host} ${live ? s.shown : ''}`} />
    </div>
  );
};
