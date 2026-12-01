// Node-only: the first HTML of each web monitor page and the folders of its assets. The page
// template (src/web/index.html) gets the title, the shared header, the page type, the main content
// from the shared renderer (src/web/render.js, which the browser also runs for each poll) and the
// overview document as a JSON data block, so the page shows data and draws its charts before the
// first poll.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { Overview } from '../core/overview.js';
import { escapeHtml, findAccount, pageTitle, renderHeader, renderPageBody, type PageView } from '../web/render.js';
import { readOverview, type RunnableJobs } from './overview.js';
import type { PageRenderer, PageResponse, PageRoute } from './web.js';

/** The uPlot files the page loads; the build copies them to dist/web/. */
export const UPLOT_FILES = ['uPlot.iife.min.js', 'uPlot.min.css'] as const;

/**
 * The folders GET /assets/<file> serves from. In the build, dist/web/ holds every file. From
 * source (tests, a dev run), src/web/ holds the page files and uPlot comes from node_modules.
 */
export function webAssetDirs(): string[] {
  const web = fileURLToPath(new URL('../web/', import.meta.url));
  if (UPLOT_FILES.every((file) => existsSync(join(web, file)))) return [web];
  const uplot = dirname(createRequire(import.meta.url).resolve(`uplot/dist/${UPLOT_FILES[0]}`));
  return [web, uplot];
}

/** Reads the page template once; the caller keeps it. */
export function loadPageTemplate(dirs: readonly string[] = webAssetDirs()): string {
  for (const dir of dirs) {
    const path = join(dir, 'index.html');
    if (existsSync(path)) return readFileSync(path, 'utf8');
  }
  throw new Error(`no index.html in ${dirs.join(', ')}`);
}

/**
 * JSON that is safe in a <script type="application/json"> block: no "<", ">" or "&" can end the
 * block or start a comment, and JSON.parse reads the escapes back as the same characters.
 */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Fills the template with the overview for one page view. A function replacer, so no "$" in a
 * value is special.
 */
export function renderPage(template: string, overview: Overview, view: PageView = { page: 'overview' }): string {
  const parts: Record<string, string> = {
    title: escapeHtml(pageTitle(overview, view)),
    header: renderHeader(overview),
    page: view.page,
    account: view.page === 'account' ? escapeHtml(view.accountId) : '',
    main: renderPageBody(overview, view),
    data: scriptJson(overview),
  };
  return template.replace(/\{\{(title|header|page|account|main|data)\}\}/g, (_, key: string) => parts[key] ?? '');
}

/** The page of a route: 404 and the not-found page when the route names an unknown account. */
export function renderRoute(template: string, overview: Overview, route: PageRoute): PageResponse {
  if (route.page === 'account' && findAccount(overview, route.accountId) === undefined) {
    return { status: 404, html: renderPage(template, overview, { page: 'not-found' }) };
  }
  return { status: 200, html: renderPage(template, overview, route) };
}

/** The pages of GET /, /account/<accountId> and /service on an open database, with the template read once. */
export function pageRenderer(db: DatabaseSync, template: string, runnable: () => RunnableJobs = () => []): PageRenderer {
  return (now, route) => renderRoute(template, readOverview(db, now, runnable()), route);
}
