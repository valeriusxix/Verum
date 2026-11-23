/**
 * Lenis for the project page (§7.2: landing + project page). No GSAP here: its own rAF loop.
 * Tables, modals and code blocks opt out with `data-lenis-prevent`. Never loaded under reduced motion.
 */
import Lenis from 'lenis';

export const startLenis = (): (() => void) => {
  const lenis = new Lenis({ lerp: 0.1, smoothWheel: true });
  let raf = requestAnimationFrame(function loop(t) {
    lenis.raf(t);
    raf = requestAnimationFrame(loop);
  });
  return () => {
    cancelAnimationFrame(raf);
    lenis.destroy();
  };
};
