/**
 * The Record's height field (§7.4), pure and deterministic so the WebGL terrain and the build-time
 * SVG fallback draw the same ridge.
 *
 *  - x (columns) is time: the last 90 days of chain txs per day with the oracle bot subtracted
 *    (GET /v1/chain/activity, `real_txs`), oldest on the left.
 *  - z (rows) gives the series depth: a ridge profile across z with a little seeded noise, so the
 *    shape reads as a landscape, not a bar chart. The x-profile is always the real data.
 */

export const TERRAIN = { width: 160, depth: 60, cols: 180, rows: 60 } as const;

/**
 * Smooth a daily series (5-day triangular kernel) and scale to 0–1 in proportion to its maximum
 * (not min–max, which would turn a small dip into a canyon). Empty -> flat.
 */
export const normaliseSeries = (values: readonly number[]): number[] => {
  if (!values.length) return [];
  const sm = values.map((_, i) => {
    let s = 0;
    let w = 0;
    for (let k = -2; k <= 2; k++) {
      const v = values[i + k];
      if (v === undefined) continue;
      const wk = 3 - Math.abs(k);
      s += v * wk;
      w += wk;
    }
    return s / w;
  });
  const max = Math.max(...sm);
  return sm.map((v) => (max > 0 ? v / max : 0.4));
};

/** Mulberry32: tiny seeded PRNG. */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Value-noise lattice, bilinear, seeded. */
const makeNoise = (seed: number, gx: number, gz: number) => {
  const r = rng(seed);
  const grid = Array.from({ length: (gx + 1) * (gz + 1) }, r);
  return (u: number, v: number) => {
    const x = u * gx;
    const z = v * gz;
    const x0 = Math.min(gx - 1, Math.floor(x));
    const z0 = Math.min(gz - 1, Math.floor(z));
    const fx = x - x0;
    const fz = z - z0;
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);
    const at = (i: number, j: number) => grid[j * (gx + 1) + i]!;
    const a = at(x0, z0) + (at(x0 + 1, z0) - at(x0, z0)) * sx;
    const b = at(x0, z0 + 1) + (at(x0 + 1, z0 + 1) - at(x0, z0 + 1)) * sx;
    return a + (b - a) * sz;
  };
};

/** Linear sample of a normalised series at u in [0, 1]. */
const sample = (series: readonly number[], u: number) => {
  if (!series.length) return 0.4;
  if (series.length === 1) return series[0]!;
  const x = u * (series.length - 1);
  const i = Math.min(series.length - 2, Math.floor(x));
  const f = x - i;
  return series[i]! * (1 - f) + series[i + 1]! * f;
};

/**
 * Heights in [0, 1] for a (cols+1) × (rows+1) vertex grid, row-major (row = z, back to front).
 * `series` is the raw daily real tx counts, oldest first.
 */
export const terrainHeights = (series: readonly number[], cols: number = TERRAIN.cols, rows: number = TERRAIN.rows): Float32Array => {
  const s = normaliseSeries(series);
  const noise = makeNoise(1990, 12, 6);
  const out = new Float32Array((cols + 1) * (rows + 1));
  for (let j = 0; j <= rows; j++) {
    const v = j / rows;
    // Ridge across depth: highest near the middle, falling to the front and back edges.
    const zc = (v - 0.55) / 0.32;
    const profile = Math.exp(-zc * zc);
    for (let i = 0; i <= cols; i++) {
      const u = i / cols;
      const n = noise(u, v);
      const h = sample(s, u) * profile * (0.75 + 0.5 * n) + 0.06 * n;
      out[j * (cols + 1) + i] = Math.min(1, Math.max(0, h));
    }
  }
  return out;
};
