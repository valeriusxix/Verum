/**
 * Landing motion (§7.5), lazy: GSAP + ScrollTrigger + Lenis. Never loaded under reduced motion.
 *
 *  - Lenis: lerp 0.1, smoothWheel, native touch; synced with ScrollTrigger and driven by gsap.ticker.
 *  - Reveals: each section's panels rise 24 px and fade 0 -> 1 over 0.6 s, stagger 0.06,
 *    once, start 'top 80%'. Never reversed. Content isn't hidden in HTML: the `js-motion` class
 *    goes on <html> first, and only elements still below the fold are set up to reveal.
 *  - Layered parallax: WebGL terrain, dot grid and glass panels at 0.2 / 0.5 / 1.0 scroll speed,
 *    max offset 40 px; panels also float ≤ 6 px.
 *  - Camera scrub: the 3 sections move the scene through its 3 keyframes (sceneBus.progress).
 */
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { sceneBus } from '../scene/bus';

gsap.registerPlugin(ScrollTrigger);

const MAX_OFFSET = 40;

export const startLandingMotion = (root: HTMLElement): (() => void) => {
  document.documentElement.classList.add('js-motion');
  const lenis = new Lenis({ lerp: 0.1, smoothWheel: true });
  lenis.on('scroll', ScrollTrigger.update);
  const tick = (time: number) => lenis.raf(time * 1000);
  gsap.ticker.add(tick);
  gsap.ticker.lagSmoothing(0);

  const revealed: HTMLElement[] = [];
  const ctx = gsap.context(() => {
    // Reveals, per section. Panels already in view stay as they are.
    root.querySelectorAll<HTMLElement>('[data-reveal-group]').forEach((group) => {
      const items = [...group.querySelectorAll<HTMLElement>('[data-reveal]')].filter((el) => el.getBoundingClientRect().top > window.innerHeight * 0.8);
      if (!items.length) return;
      revealed.push(...items);
      gsap.from(items, {
        y: 24,
        opacity: 0,
        duration: 0.6,
        stagger: 0.06,
        ease: 'power2.out',
        clearProps: 'transform,opacity',
        scrollTrigger: { trigger: group, start: 'top 80%', once: true },
      });
    });

    // Camera keyframes: section n scrubs progress from n-1 to n as it scrolls into view.
    const sections = [...root.querySelectorAll<HTMLElement>('[data-scene-key]')];
    sections.forEach((sec, i) => {
      ScrollTrigger.create({
        trigger: sec,
        start: 'top bottom',
        end: 'top 30%',
        scrub: true,
        onUpdate: (self) => {
          sceneBus.progress = Math.min(2, i + self.progress);
        },
      });
    });

    // Parallax: offsets grow with scroll, capped at 40 px (terrain 0.2, grid 0.5 of the panels' 1.0).
    const scene = document.querySelector<HTMLElement>('[data-scene-layer]');
    const docEl = document.documentElement;
    ScrollTrigger.create({
      start: 0,
      end: 'max',
      onUpdate: (self) => {
        const y = self.scroll();
        const terrain = Math.min(MAX_OFFSET, y * 0.2 * 0.1);
        const grid = Math.min(MAX_OFFSET, y * 0.5 * 0.1);
        if (scene) scene.style.transform = `translate3d(0, ${-terrain}px, 0)`;
        docEl.style.setProperty('--grid-shift', `${-grid}px`);
      },
    });

    // Panels float ≤ 6 px.
    root.querySelectorAll<HTMLElement>('[data-float]').forEach((el) => {
      gsap.fromTo(el, { y: 3 }, { y: -3, ease: 'none', scrollTrigger: { trigger: el, start: 'top bottom', end: 'bottom top', scrub: true } });
    });
  }, root);

  // Trigger points are measured now, while skeletons may still stand in for data. When the content
  // changes height (data arrives, fonts load), measure again, or a reveal can fire late or never.
  let refreshTimer = 0;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => ScrollTrigger.refresh(), 150);
  });
  ro.observe(root);
  // Printing (or anything else that never scrolls) must still see every panel.
  const revealAll = () => gsap.set(revealed, { clearProps: 'transform,opacity' });
  window.addEventListener('beforeprint', revealAll);

  return () => {
    ro.disconnect();
    window.clearTimeout(refreshTimer);
    window.removeEventListener('beforeprint', revealAll);
    ctx.revert();
    gsap.ticker.remove(tick);
    gsap.ticker.lagSmoothing(500, 33); // GSAP's default, turned off above while Lenis drives the ticker
    lenis.destroy();
    sceneBus.progress = 0;
    const scene = document.querySelector<HTMLElement>('[data-scene-layer]');
    if (scene) scene.style.transform = '';
    document.documentElement.style.removeProperty('--grid-shift');
    document.documentElement.classList.remove('js-motion');
  };
};
