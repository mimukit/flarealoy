// Node-only: the web monitor that `flarealoy run` starts next to the scheduler. One node:http
// server with a PIN screen, a global wrong PIN limit, in-memory sessions, and nine routes: the
// pages GET /, GET /account/<accountId> and GET /service, POST /login, POST /logout,
// GET /api/overview, POST /api/run, POST /api/account-plan and GET /assets/<file>. It never
// writes to Cloudflare: POST /api/run only asks the scheduler to run one of its jobs now, and
// POST /api/account-plan writes the plan choice to core_accounts only. A request that fails gets 500 and one log line; a port that cannot open gets one log
// line and no server, so the jobs run on without the page.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { AccountError, planChoiceChange, type AccountStore } from '../core/accounts.js';
import type { JobRun, SchedulerLog } from '../core/scheduler.js';

export const DEFAULT_WEB_PORT = 8080;
export const MIN_PIN_LENGTH = 6;
const MIN = 60_000;
/** 5 wrong PINs within 15 minutes lock every PIN for 15 minutes. The limit is global, not per client. */
const WRONG_PIN_LIMIT = 5;
const WRONG_PIN_WINDOW_MS = 15 * MIN;
const LOCKOUT_MS = 15 * MIN;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const SESSION_COOKIE = 'flarealoy_session';
/** The login form holds one short field; a larger body is refused. */
const MAX_BODY_BYTES = 4096;
const ASSET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const ASSET_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export type WebConfig = { kind: 'off' } | { kind: 'error'; message: string } | { kind: 'on'; pin: string; port: number };

/** Reads FLAREALOY_WEB_PIN and FLAREALOY_WEB_PORT. An error message never holds the PIN. */
export function webConfig(env: Record<string, string | undefined>): WebConfig {
  const pin = env.FLAREALOY_WEB_PIN;
  if (pin === undefined || pin === '') return { kind: 'off' };
  const length = [...pin].length;
  if (length < MIN_PIN_LENGTH) return { kind: 'error', message: `FLAREALOY_WEB_PIN must have at least ${MIN_PIN_LENGTH} characters; it has ${length}` };
  const text = env.FLAREALOY_WEB_PORT;
  if (text === undefined || text === '') return { kind: 'on', pin, port: DEFAULT_WEB_PORT };
  const port = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  if (!(port >= 0 && port <= 65535)) return { kind: 'error', message: `FLAREALOY_WEB_PORT must be a port number from 0 to 65535; got: ${text}` };
  return { kind: 'on', pin, port };
}

/**
 * The data of GET /api/overview, built at `now`. Phase 3 plugs the real overview view model in
 * here; until then the server answers with a placeholder.
 */
export type OverviewProvider = (now: Date) => unknown | Promise<unknown>;

/**
 * A page the server renders: the overview (`/`), one account (`/account/<accountId>`, with the raw
 * `tab` and `range` query values) or the service (`/service`).
 */
export type PageRoute = { page: 'overview' } | { page: 'account'; accountId: string; tab?: string | undefined; range?: string | undefined } | { page: 'service' };

/** The answer to a page request: 200, or 404 for an account that does not exist. */
export interface PageResponse {
  status: number;
  html: string;
}

/** The HTML of a page route with a session, built at `now`. */
export type PageRenderer = (now: Date, route: PageRoute) => PageResponse | Promise<PageResponse>;

/** The scheduler side of POST /api/run: the JobTrigger of the running loop. */
export interface JobRunner {
  /** The names of the jobs the loop runs. */
  jobs(): string[];
  /** Runs a job now; resolves with the run, or undefined when the service stopped first. */
  request(name: string): Promise<JobRun | undefined>;
}

export interface WebServerOptions {
  pin: string;
  port: number;
  /** Default: 0.0.0.0. Inside the container the compose file limits the host address. */
  host?: string;
  /** Default: the real time. The wrong PIN limit, the sessions and the log lines use it. */
  now?: () => Date;
  log: SchedulerLog;
  /** Default: a placeholder document. */
  overview?: OverviewProvider;
  /** Default: a plain page with the text "flarealoy"; every account route is 404. */
  page?: PageRenderer;
  /**
   * The folder, or the folders in search order, that GET /assets/<file> serves from. Default: none,
   * so every asset is 404.
   */
  assetsDir?: string | readonly string[];
  /** The jobs POST /api/run can start. Default: none, so the route answers 404. */
  jobs?: JobRunner;
  /** The accounts POST /api/account-plan changes. Default: none, so the route answers 404. */
  accounts?: Pick<AccountStore, 'get' | 'set'>;
}

export interface WebServer {
  /** The bound port, useful when the options asked for port 0. */
  port: number;
  /** Stops the server and drops open connections. Safe to call more than once. */
  close(): Promise<void>;
}

const placeholderOverview: OverviewProvider = () => ({ overview: 'not built yet' });

const placeholderPage: PageRenderer = (_now, route) => ({
  status: route.page === 'account' ? 404 : 200,
  html: htmlDocument('flarealoy', '<h1>flarealoy</h1>\n<form method="post" action="/logout"><button type="submit">Log out</button></form>'),
});

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/**
 * A page shell with the shared style sheet and the theme file. The theme file sets the stored theme
 * before the first paint; a page can add deferred script files after it. No inline script or style,
 * because the CSP forbids both. Without an asset folder the links are 404 and the page still works unstyled.
 */
function htmlDocument(title: string, body: string, bodyClass?: string, deferredScripts: readonly string[] = []): string {
  const scripts = deferredScripts.map((src) => `<script src="${escapeHtml(src)}" defer></script>\n`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<script src="/assets/theme.js"></script>
${scripts}<link rel="stylesheet" href="/assets/style.css">
</head>
<body${bodyClass === undefined ? '' : ` class="${escapeHtml(bodyClass)}"`}>
${body}
</body>
</html>
`;
}

/** The logo mark: a shield with a flame, drawn in the text color. */
const LOGO_MARK = `<svg class="pin-logo" width="40" height="44" viewBox="0 0 40 44" aria-hidden="true">
<path d="M20 2 37 8v13c0 10.5-7.1 18.6-17 21C10.1 39.6 3 31.5 3 21V8Z" fill="currentColor"/>
<path d="M20.6 11.5c.6 4.2-4.6 6.6-4.6 11.6a5.6 5.6 0 0 0 4 5.4c-1-1.6-.8-3.8 1-5.4 1.2 2.2 3.9 2.8 3.9 5.4a5.6 5.6 0 0 0 3.7-5.3c0-6.3-4.9-8.2-8-11.7Z" class="pin-logo-flame"/>
</svg>`;

/** The eye icons of the show PIN button. pin.js shows the button and swaps the icons. */
const EYE_ICONS = `<svg class="icon icon-eye" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
<svg class="icon icon-eye-off" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.9 3.8M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m2 2 20 20"/></svg>`;

/** The PIN screen: one small card in the middle of the page, on a faint dot grid. */
function pinScreen(message?: string): string {
  const error = message === undefined ? '' : `<p class="pin-error" role="alert">${escapeHtml(message)}</p>\n`;
  return htmlDocument(
    'flarealoy: PIN',
    `<main class="pin-card">
${LOGO_MARK}
<h1 class="brand">flarealoy</h1>
<p class="pin-sub">Cloudflare monitor</p>
${error}<form method="post" action="/login">
<label class="pin-label" for="pin">PIN</label>
<div class="pin-field">
<input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="current-password" required autofocus>
<button class="pin-toggle" type="button" aria-controls="pin" aria-label="Show PIN" aria-pressed="false" hidden>
${EYE_ICONS}
</button>
</div>
<button class="button-primary" type="submit">Unlock</button>
</form>
</main>`,
    'pin-page',
    ['/assets/pin.js'],
  );
}

function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}

/** Compares in constant time: both sides are SHA-256 digests of equal length. */
function samePin(given: string, expected: Buffer): boolean {
  return timingSafeEqual(sha256(given), expected);
}

function cookieValue(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * The cookie gets Secure only on an HTTPS request: a TLS socket, or a proxy that says
 * `X-Forwarded-Proto: https`. Browsers refuse a Secure cookie on http:// to a tailnet IP, and
 * WireGuard already encrypts the tailnet. A client that fakes the header only adds Secure to its own
 * cookie, so trusting it weakens nothing.
 */
function isHttps(req: IncomingMessage): boolean {
  if ((req.socket as Socket & { encrypted?: boolean }).encrypted === true) return true;
  const proto = req.headers['x-forwarded-proto'];
  const first = (Array.isArray(proto) ? proto[0] : proto)?.split(',')[0]?.trim().toLowerCase();
  return first === 'https';
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Headers on every response. */
function baseHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', "default-src 'self'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(body);
}

const HTML = 'text/html; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT = 'text/plain; charset=utf-8';

/** The routes and the methods each one takes. A path not listed is a GET-only 404. */
const ALLOW: Record<string, string> = { '/': 'GET', '/service': 'GET', '/api/overview': 'GET', '/api/run': 'POST', '/api/account-plan': 'POST', '/login': 'POST', '/logout': 'POST' };

const ACCOUNT_PATH = /^\/account\/([^/]+)$/;

/** The page route of a URL, or undefined when its path is not a page. */
function pageRoute(url: URL): PageRoute | undefined {
  const path = url.pathname;
  if (path === '/') return { page: 'overview' };
  if (path === '/service') return { page: 'service' };
  const match = ACCOUNT_PATH.exec(path);
  if (match === null) return undefined;
  try {
    const accountId = decodeURIComponent(match[1] as string);
    return { page: 'account', accountId, tab: url.searchParams.get('tab') ?? undefined, range: url.searchParams.get('range') ?? undefined };
  } catch {
    return undefined;
  }
}

/**
 * True when the request comes from this page. A browser sends Origin on every POST from a script;
 * a request without it (curl) passes, because the session cookie and the JSON body still guard it.
 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const host = req.headers.host;
  if (host === undefined || !URL.canParse(origin)) return false;
  return new URL(origin).host === host;
}

/** Starts the web server. Returns undefined, after one log line, when the port cannot open. */
export async function startWebServer(options: WebServerOptions): Promise<WebServer | undefined> {
  const { log } = options;
  const host = options.host ?? '0.0.0.0';
  const now = options.now ?? (() => new Date());
  const overview = options.overview ?? placeholderOverview;
  const page = options.page ?? placeholderPage;
  const assetDirs: readonly string[] = options.assetsDir === undefined ? [] : typeof options.assetsDir === 'string' ? [options.assetsDir] : options.assetsDir;
  const expected = sha256(options.pin);
  const sessions = new Map<string, number>();
  let wrongPins: number[] = [];
  let lockedUntil = 0;
  const line = (text: string) => `${now().toISOString()} flarealoy web: ${text}`;

  function hasSession(req: IncomingMessage, at: number): boolean {
    const token = cookieValue(req, SESSION_COOKIE);
    if (token === undefined) return false;
    const expires = sessions.get(token);
    if (expires === undefined) return false;
    if (expires <= at) {
      sessions.delete(token);
      return false;
    }
    return true;
  }

  function cookie(req: IncomingMessage, value: string, maxAge: number): string {
    return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
  }

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const at = now().getTime();
    if (at < lockedUntil) return send(res, 429, HTML, pinScreen('Too many wrong PINs. Try again later.'), { 'Retry-After': String(Math.ceil((lockedUntil - at) / 1000)) });
    const pin = new URLSearchParams(body).get('pin') ?? '';
    if (samePin(pin, expected)) {
      for (const [token, expires] of sessions) if (expires <= at) sessions.delete(token);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, at + SESSION_SECONDS * 1000);
      return send(res, 303, TEXT, '', { Location: '/', 'Set-Cookie': cookie(req, token, SESSION_SECONDS) });
    }
    wrongPins = [...wrongPins.filter((t) => t > at - WRONG_PIN_WINDOW_MS), at];
    if (wrongPins.length >= WRONG_PIN_LIMIT) {
      wrongPins = [];
      lockedUntil = at + LOCKOUT_MS;
      log.err(line(`${WRONG_PIN_LIMIT} wrong PINs in 15 minutes; every PIN is refused until ${new Date(lockedUntil).toISOString()}`));
      return send(res, 429, HTML, pinScreen('Too many wrong PINs. Try again later.'), { 'Retry-After': String(LOCKOUT_MS / 1000) });
    }
    send(res, 401, HTML, pinScreen('Wrong PIN.'));
  }

  const jsonAnswer = (res: ServerResponse) => (status: number, value: unknown) => send(res, status, JSON_TYPE, JSON.stringify(value), { 'Cache-Control': 'no-store' });

  /**
   * The checks of a JSON write route: a session (401), this page as the origin (403), a JSON
   * content type (415) and a JSON object body (400). Returns the body, or undefined after the
   * answer. Only a JSON body from this page is taken, so a form on another site cannot write.
   */
  async function jsonBody(req: IncomingMessage, res: ServerResponse, at: Date): Promise<Record<string, unknown> | undefined> {
    const json = jsonAnswer(res);
    if (!hasSession(req, at.getTime())) return void json(401, { error: 'no session' });
    if (!sameOrigin(req)) return void json(403, { error: 'the request comes from another site' });
    if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return void json(415, { error: 'send a JSON body' });
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (error) {
      if (error instanceof BodyTooLarge) throw error;
      return void json(400, { error: 'the body is not JSON' });
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return void json(400, { error: 'the body is not a JSON object' });
    return body as Record<string, unknown>;
  }

  /**
   * POST /api/run with {"job": "<name>"}: asks the scheduler to run the job now and answers when
   * the run ends, with {"run": <the recorded run>}. A run that already waits or runs is joined.
   */
  async function runJob(req: IncomingMessage, res: ServerResponse, at: Date): Promise<void> {
    const json = jsonAnswer(res);
    const body = await jsonBody(req, res, at);
    if (body === undefined) return;
    const name = body.job;
    if (typeof name !== 'string' || name === '') return json(400, { error: 'the body needs a job name' });
    const runner = options.jobs;
    if (runner === undefined || !runner.jobs().includes(name)) return json(404, { error: `no job ${name}` });
    log.out(line(`run now: ${name}`));
    let run: JobRun | undefined;
    try {
      run = await runner.request(name);
    } catch (error) {
      return json(503, { error: (error as Error).message });
    }
    if (run === undefined) return json(503, { error: 'the service stopped before the run ended' });
    return json(200, { run });
  }

  /**
   * POST /api/account-plan with {"accountId": "<id>", "plan": "auto" | "free" | "paid"}: the plan
   * control of the Settings tab. Free or paid sets the plan by hand (source manual); auto goes back
   * to detection and keeps the plan until the next usage.check run. It writes core_accounts only,
   * never Cloudflare, and answers with the account's plan and source.
   */
  async function setAccountPlan(req: IncomingMessage, res: ServerResponse, at: Date): Promise<void> {
    const json = jsonAnswer(res);
    const body = await jsonBody(req, res, at);
    if (body === undefined) return;
    const { accountId, plan } = body;
    if (typeof accountId !== 'string' || accountId === '') return json(400, { error: 'the body needs an account ID' });
    if (typeof plan !== 'string') return json(400, { error: 'the body needs a plan: auto, free or paid' });
    const accounts = options.accounts;
    const current = accounts?.get(accountId);
    if (accounts === undefined || current === undefined) return json(404, { error: `no account ${accountId}` });
    let change;
    try {
      change = planChoiceChange(current, plan);
    } catch (error) {
      if (error instanceof AccountError) return json(400, { error: error.message });
      throw error;
    }
    const changed = accounts.set(accountId, change);
    log.out(line(`plan of ${changed.label} (${accountId}): ${changed.planSource === 'auto' ? 'auto' : `${changed.plan} (manual)`}`));
    return json(200, { accountId, plan: changed.plan, planSource: changed.planSource });
  }

  async function asset(res: ServerResponse, name: string): Promise<void> {
    const dot = name.lastIndexOf('.');
    const type = dot > 0 ? ASSET_TYPES[name.slice(dot)] : undefined;
    if (!ASSET_NAME.test(name) || type === undefined) return send(res, 404, TEXT, 'not found\n');
    for (const dir of assetDirs) {
      let data: Buffer;
      try {
        data = await readFile(join(dir, name));
      } catch {
        continue;
      }
      return send(res, 200, type, data, { 'Cache-Control': 'no-cache' });
    }
    send(res, 404, TEXT, 'not found\n');
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    baseHeaders(res);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const isAsset = path.startsWith('/assets/');
    const allow = ALLOW[path] ?? 'GET';
    if (req.method !== allow) return send(res, 405, TEXT, 'method not allowed\n', { Allow: allow });
    if (isAsset) return asset(res, path.slice('/assets/'.length));
    const at = now();
    const route = pageRoute(url);
    if (route !== undefined) {
      if (!hasSession(req, at.getTime())) return send(res, 200, HTML, pinScreen(), { 'Cache-Control': 'no-store' });
      const answer = await page(at, route);
      return send(res, answer.status, HTML, answer.html, { 'Cache-Control': 'no-store' });
    }
    switch (path) {
      case '/api/overview':
        if (!hasSession(req, at.getTime())) return send(res, 401, JSON_TYPE, JSON.stringify({ error: 'no session' }), { 'Cache-Control': 'no-store' });
        return send(res, 200, JSON_TYPE, JSON.stringify(await overview(at)), { 'Cache-Control': 'no-store' });
      case '/api/run':
        return runJob(req, res, at);
      case '/api/account-plan':
        return setAccountPlan(req, res, at);
      case '/login':
        return login(req, res);
      case '/logout': {
        const token = cookieValue(req, SESSION_COOKIE);
        if (token !== undefined) sessions.delete(token);
        return send(res, 303, TEXT, '', { Location: '/', 'Set-Cookie': cookie(req, '', 0) });
      }
      default:
        return send(res, 404, TEXT, 'not found\n');
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof BodyTooLarge) {
        if (!res.headersSent) send(res, 413, TEXT, 'request too large\n', { Connection: 'close' });
        return;
      }
      log.err(line(`${req.method ?? '?'} ${req.url ?? '?'} failed: ${(error as Error).message}`));
      if (res.headersSent) res.destroy();
      else send(res, 500, TEXT, 'internal error\n');
    });
  });

  const listened = await new Promise<NodeJS.ErrnoException | undefined>((resolve) => {
    server.once('error', resolve);
    server.listen(options.port, host, () => {
      server.off('error', resolve);
      resolve(undefined);
    });
  });
  if (listened !== undefined) {
    log.err(line(`cannot listen on ${host}:${options.port} (${listened.code ?? listened.message}); the jobs run without the web page`));
    return undefined;
  }
  // A later server error is logged and never stops the jobs.
  server.on('error', (error) => log.err(line(`server error: ${error.message}`)));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;
  log.out(line(`listening on ${host}:${port}`));

  let closing: Promise<void> | undefined;
  return {
    port,
    close() {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      return closing;
    },
  };
}
