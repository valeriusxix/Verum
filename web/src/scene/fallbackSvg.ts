/**
 * Static fallback for the WebGL scene (§7.1, §7.4): an SVG contour of the same Record, generated
 * at build time (web/vite.config.ts) from GET /v1/chain/activity, or from the committed seed
 * (web/scene-seed.json) when the API isn't reachable during the build. Ridge lines are drawn back
 * to front, each filled with the page colour so nearer ridges hide farther ones. Ash lines, peaks
 * in verdigris, one aurum Line at the 90-day real-activity share. No randomness: same data, same
 * image.
 */
import { terrainHeights } from './terrain';

const W = 1600;
const H = 700;
const COLS = 90;
const ROWS = 40;
const NOX = '#08090B';
const ASH = '#858A90';
const VERDIGRIS = '#4FD6B0';
const AURUM = '#E8B04A';

const f = (n: number) => String(Math.round(n));

export const renderFallbackSvg = (real: readonly number[], share: number | null): string => {
  const h = terrainHeights(real, COLS, ROWS);
  const parts: string[] = [];
  // Back (j = 0) to front (j = ROWS), every other row.
  for (let j = 0; j <= ROWS; j += 2) {
    const depth = j / ROWS; // 0 back … 1 front
    const spread = 0.62 + 0.38 * depth;
    const base = 300 + depth * 360;
    const amp = 120 + 160 * depth;
    const pts: [number, number, number][] = [];
    for (let i = 0; i <= COLS; i++) {
      const u = i / COLS;
      const v = h[j * (COLS + 1) + i]!;
      pts.push([W / 2 + (u - 0.5) * W * spread * 1.15, base - v * amp, v]);
    }
    const line = pts.map(([x, y], k) => `${k ? 'L' : 'M'}${f(x)} ${f(y)}`).join('');
    const op = (0.3 + 0.5 * depth).toFixed(2);
    parts.push(`<path d="${line}L${f(pts.at(-1)![0])} ${H}L${f(pts[0]![0])} ${H}Z" fill="${NOX}"/>`);
    parts.push(`<path d="${line}" fill="none" stroke="${ASH}" stroke-opacity="${op}" stroke-width="1"/>`);
    // Peaks in verdigris: runs of points above 0.6.
    let run: string[] = [];
    const flush = () => {
      if (run.length > 1) parts.push(`<path d="${run.join('')}" fill="none" stroke="${VERDIGRIS}" stroke-opacity="${op}" stroke-width="1"/>`);
      run = [];
    };
    pts.forEach(([x, y, v]) => {
      if (v > 0.72) run.push(`${run.length ? 'L' : 'M'}${f(x)} ${f(y)}`);
      else flush();
    });
    flush();
  }
  if (share !== null && Number.isFinite(share)) {
    const y = 660 - Math.min(1, Math.max(0, share)) * 280;
    parts.push(`<line x1="80" x2="${W - 80}" y1="${f(y)}" y2="${f(y)}" stroke="${AURUM}" stroke-opacity="0.8" stroke-width="1"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice">${parts.join('')}</svg>\n`;
};
