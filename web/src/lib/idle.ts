/**
 * Runs `cb` once the page has loaded and painted, then when the browser is idle (or after `timeout`
 * at the latest, §7.1: "after requestIdleCallback or 1.5 s"). Waiting for `load` + a frame matters:
 * requestIdleCallback alone can fire before the first paint, and creating a WebGL context then can
 * hold the first paint back by seconds while the GPU process starts. Returns a canceller.
 */
export const whenIdle = (cb: () => void, timeout = 1500): (() => void) => {
  let cancelled = false;
  let cancelInner = () => {};
  const schedule = () => {
    if (cancelled) return;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(() => !cancelled && cb(), { timeout });
        cancelInner = () => window.cancelIdleCallback(id);
      } else {
        const id = window.setTimeout(() => !cancelled && cb(), timeout);
        cancelInner = () => window.clearTimeout(id);
      }
    });
    cancelInner = () => cancelAnimationFrame(raf);
  };
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener('load', schedule);
    cancelInner();
  };
};
