/**
 * Low-power detection (§7.4): no WebGL2, or `hardwareConcurrency ≤ 4 && deviceMemory ≤ 4`, or
 * reduced motion -> the static SVG fallback. Small and dependency-free: it ships in the main
 * bundle and decides whether the three.js chunk is ever fetched.
 *
 * Reduced motion: §7.4 lists it as a fallback trigger, §7.5 says "WebGL renders one static frame".
 * The static SVG satisfies both (a still image of the same ridge) without downloading three.js.
 */
export type SceneQuality = 'off' | 'mobile' | 'desktop';

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let cached: SceneQuality | null = null;

export const sceneQuality = (): SceneQuality => {
  if (cached) return cached;
  if (typeof window === 'undefined' || prefersReducedMotion()) return (cached = 'off');
  // Cheap checks first, so a low-power device never creates a GL context at all.
  const cores = navigator.hardwareConcurrency ?? 8;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (cores <= 4 && memory <= 4) return (cached = 'off');
  try {
    // Call only after first paint (whenIdle): creating a GL context can block while the GPU starts.
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return (cached = 'off');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    return (cached = 'off');
  }
  const mobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 720;
  return (cached = mobile ? 'mobile' : 'desktop');
};
