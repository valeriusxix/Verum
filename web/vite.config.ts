import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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

export default defineConfig({
  plugins: [selfHostedFonts(), react()],
  envDir: '..',
  build: { target: 'es2022' },
});
