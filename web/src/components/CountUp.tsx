/**
 * Landing KPI numbers (§7.5): count up over 0.8 s the first time they scroll into view; on a data
 * refresh they cross-fade instead of recounting. The final value is rendered from the start (no
 * hidden content, §7.1); the count-up runs only once landing motion is on (`html.js-motion`), never
 * under reduced motion, and only for numbers not already on screen.
 */
import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../scene/quality';

const DURATION = 800;

export const CountUp = ({ value, format, className }: { value: number; format: (n: number) => string; className?: string }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<number | null>(null);
  const counted = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || counted.current || prefersReducedMotion()) return;
    if (el.getBoundingClientRect().top < window.innerHeight) {
      counted.current = true; // already visible: show as is
      return;
    }
    let raf = 0;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting) || counted.current) return;
      counted.current = true;
      io.disconnect();
      if (!document.documentElement.classList.contains('js-motion')) return;
      const t0 = performance.now();
      const run = (t: number) => {
        const p = Math.min(1, (t - t0) / DURATION);
        const eased = 1 - (1 - p) ** 3;
        setShown(p < 1 ? value * eased : null);
        if (p < 1) raf = requestAnimationFrame(run);
      };
      raf = requestAnimationFrame(run);
    });
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [value]);

  return (
    <span ref={ref} className={className}>
      {/* keyed by value: a data refresh re-mounts the text, which cross-fades (.count-fade) */}
      <span key={value} className="count-fade">
        {format(shown === null ? value : Math.round(shown))}
      </span>
    </span>
  );
};
