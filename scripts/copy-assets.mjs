// Copies the files the compiled code needs next to it in dist/: the default baseline, so
// `flarealoy security init` finds it, and the web monitor page (src/web/) with the uPlot files from
// node_modules, so `flarealoy run` serves them from dist/web/. The page loads nothing from a CDN.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

mkdirSync('dist/modules/security/baseline', { recursive: true });
copyFileSync('src/modules/security/baseline/default.yaml', 'dist/modules/security/baseline/default.yaml');

const WEB_FILES = ['index.html', 'style.css', 'app.js', 'render.js', 'render.d.ts', 'theme.js', 'pin.js'];
const UPLOT_DIR = 'node_modules/uplot/dist';
const UPLOT_FILES = ['uPlot.iife.min.js', 'uPlot.min.css'];

mkdirSync('dist/web', { recursive: true });
for (const file of WEB_FILES) copyFileSync(join('src/web', file), join('dist/web', file));
for (const file of UPLOT_FILES) {
  const from = join(UPLOT_DIR, file);
  if (!existsSync(from)) throw new Error(`${from} is missing; run pnpm install`);
  copyFileSync(from, join('dist/web', file));
}
