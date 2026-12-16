import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { renderFallbackSvg } from './src/scene/fallbackSvg';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Self-hosted fonts (§7.2): copy the few woff2 files we use from @fontsource into public/fonts
 * under stable names, so index.html can preload Geist 400/500 by URL. public/fonts is gitignored.
 */
const FONTS: Record<string, string> = {
  'geist-400.woff2': '@fontsource/geist-sans/files/geist-sans-latin-400-normal.woff2',
  'geist-500.woff2': '@fontsource/geist-sans/files/geist-sans-latin-500-normal.woff2',
  'geist-600.woff2': '@fontsource/geist-sans/files/geist-sans-latin-600-normal.woff2',
  'geist-mono-400.woff2': '@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff2',
  'geist-mono-500.woff2': '@fontsource/geist-mono/files/geist-mono-latin-500-normal.woff2',
  'instrument-serif-400.woff2': '@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2',
  'instrument-serif-400-italic.woff2': '@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2',
};

const selfHostedFonts = (): Plugin => ({
  name: 'verum-fonts',
  buildStart() {
    const out = resolve(here, 'public/fonts');
    mkdirSync(out, { recursive: true });
    for (const [name, from] of Object.entries(FONTS)) copyFileSync(resolve(here, 'node_modules', from), resolve(out, name));
  },
});

interface SeedDay {
  total_txs: number;
  real_txs: number;
}

/**
 * Static scene fallback (§7.4): public/scene-fallback.svg, drawn from GET /v1/chain/activity at
 * build time, else from the committed scene-seed.json. Gitignored like the fonts.
 */
const sceneFallback = (apiUrl: string): Plugin => {
  // Dev: the file is written while the dev server starts, after Vite has listed public/, so on a fresh
  // clone it was served as index.html (a broken image) until a restart. Dev serves it from here instead.
  let svg: Promise<string> | null = null;
  const generate = async (info: (msg: string) => void): Promise<string> => {
    let days: SeedDay[] = [];
    let source = 'seed';
    try {
      const res = await fetch(`${apiUrl.replace(/\/+$/, '')}/v1/chain/activity`, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const j = (await res.json()) as { data?: { days?: SeedDay[] } };
        if (j.data?.days?.length) {
          days = j.data.days;
          source = 'api';
        }
      }
    } catch {
      /* API not running during the build: use the seed */
    }
    const seedPath = resolve(here, 'scene-seed.json');
    if (source === 'seed' && existsSync(seedPath)) days = (JSON.parse(readFileSync(seedPath, 'utf8')) as { days: SeedDay[] }).days;
    const total = days.reduce((a, d) => a + d.total_txs, 0);
    const share = total > 0 ? days.reduce((a, d) => a + d.real_txs, 0) / total : null;
    const out = renderFallbackSvg(days.map((d) => d.real_txs), share);
    mkdirSync(resolve(here, 'public'), { recursive: true });
    writeFileSync(resolve(here, 'public/scene-fallback.svg'), out);
    info(`scene fallback from ${source} (${days.length} days)`);
    return out;
  };
  return {
    name: 'verum-scene-fallback',
    configureServer(server) {
      server.middlewares.use('/scene-fallback.svg', (_req, res) => {
        svg ??= generate((m) => server.config.logger.info(m));
        void svg.then(
          (body) => {
            res.setHeader('content-type', 'image/svg+xml');
            res.end(body);
          },
          () => {
            res.statusCode = 500;
            res.end();
          },
        );
      });
    },
    async buildStart() {
      svg = generate((m) => this.info(m));
      await svg;
    },
  };
};

export default defineConfig(({ mode }) => ({
  plugins: [selfHostedFonts(), sceneFallback(loadEnv(mode, resolve(here, '..'), 'VITE_').VITE_API_URL || 'http://localhost:8787'), react()],
  envDir: '..',
  build: { target: 'es2022' },
}));
