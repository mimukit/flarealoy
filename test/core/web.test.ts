// The web monitor server: the PIN screen, the wrong PIN limit, the session cookie, the routes, the
// 405 rule and the security headers, on a real node:http server on port 0 with a fake clock.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Overview } from '../../src/core/overview.js';
import type { JobRun } from '../../src/core/scheduler.js';
import { loadPageTemplate, renderRoute } from '../../src/node/page.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import { startWebServer, webConfig, type JobRunner, type WebServer, type WebServerOptions } from '../../src/node/web.js';

const PIN = '271828';
const MIN = 60_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');

/** One account with one zone and one job, for the page routes. */
const OVERVIEW: Overview = {
  generatedAt: '2026-12-01T00:00:00.000Z',
  usage: {
    accounts: [
      { accountId: 'acc-0001', label: 'example-shop', plan: 'free', planSource: 'auto', detectedPlan: null, planError: null, planCheckedAt: null, periodStart: null, periodEnd: null, resetsAt: null, state: 'none', metrics: [] },
    ],
  },
  security: {
    zones: [{ name: 'example.com', zoneId: 'zone-0001', accountId: 'acc-0001', account: 'example-shop', state: 'in sync', changes: 0, error: null, checkedAt: null, url: null }],
  },
  service: { jobs: [], alerts: [], runnable: [] },
};
const TEMPLATE = loadPageTemplate();
const pages: Partial<WebServerOptions> = { page: (_now, route) => renderRoute(TEMPLATE, OVERVIEW, route) };

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

let server: WebServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(options: Partial<WebServerOptions> = {}) {
  const clock = { t: T0 };
  const c = capture();
  server = await startWebServer({ pin: PIN, port: 0, host: '127.0.0.1', now: () => new Date(clock.t), log: c.log, ...options });
  if (server === undefined) throw new Error('the server did not start');
  const base = `http://127.0.0.1:${server.port}`;
  const get = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...init });
  const login = (pin: string, headers: Record<string, string> = {}) =>
    get('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ pin }).toString() });
  const session = async () => {
    const res = await login(PIN);
    expect(res.status).toBe(303);
    const cookie = res.headers.get('set-cookie') ?? '';
    return cookie.split(';')[0] ?? '';
  };
  return { clock, ...c, base, get, login, session };
}

describe('webConfig', () => {
  it('is off without a PIN or with an empty PIN', () => {
    expect(webConfig({})).toEqual({ kind: 'off' });
    expect(webConfig({ FLAREALOY_WEB_PIN: '' })).toEqual({ kind: 'off' });
  });

  it('is on at port 8080 by default, or at FLAREALOY_WEB_PORT', () => {
    expect(webConfig({ FLAREALOY_WEB_PIN: PIN })).toEqual({ kind: 'on', pin: PIN, port: 8080 });
    expect(webConfig({ FLAREALOY_WEB_PIN: PIN, FLAREALOY_WEB_PORT: '9000' })).toEqual({ kind: 'on', pin: PIN, port: 9000 });
    expect(webConfig({ FLAREALOY_WEB_PIN: PIN, FLAREALOY_WEB_PORT: '' })).toEqual({ kind: 'on', pin: PIN, port: 8080 });
  });

  it('refuses a PIN shorter than 6 characters without printing it', () => {
    const config = webConfig({ FLAREALOY_WEB_PIN: '12345' });
    expect(config).toEqual({ kind: 'error', message: 'FLAREALOY_WEB_PIN must have at least 6 characters; it has 5' });
  });

  it('refuses a port that is not an integer from 0 to 65535', () => {
    for (const port of ['abc', '-1', '65536', '80.5', '8080x']) {
      expect(webConfig({ FLAREALOY_WEB_PIN: PIN, FLAREALOY_WEB_PORT: port })).toEqual({
        kind: 'error',
        message: `FLAREALOY_WEB_PORT must be a port number from 0 to 65535; got: ${port}`,
      });
    }
  });
});

describe('web server', () => {
  it('shows the PIN screen without a session, with no inline script or style', async () => {
    const s = await start();
    const res = await s.get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    expect(html).toContain('<form method="post" action="/login">');
    expect(html).toContain('name="pin"');
    expect(html).toContain('<link rel="stylesheet" href="/assets/style.css">');
    // The theme file applies the stored theme before the first paint; pin.js runs the show PIN button.
    expect([...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)].map((m) => m[0])).toEqual([
      '<script src="/assets/theme.js"></script>',
      '<script src="/assets/pin.js" defer></script>',
    ]);
    // The show PIN button stays hidden until pin.js runs, so a page without scripts has no dead button.
    expect(html).toMatch(/<button class="pin-toggle"[^>]*\shidden>/);
    expect(html).not.toMatch(/<style|style=|\son[a-z]+=/i);
    expect(s.out).toEqual(['2026-12-01T00:00:00.000Z flarealoy web: listening on 127.0.0.1:' + String((server as WebServer).port)]);
  });

  it('sets the security headers on every response', async () => {
    const s = await start();
    for (const res of [await s.get('/'), await s.get('/api/overview'), await s.get('/nope'), await s.get('/', { method: 'PUT' }), await s.login('000000')]) {
      expect(res.headers.get('content-security-policy')).toBe("default-src 'self'");
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('re-renders the PIN screen with an error and 401 on a wrong PIN', async () => {
    const s = await start();
    const res = await s.login('000000');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    const html = await res.text();
    expect(html).toContain('Wrong PIN.');
    expect(html).toContain('name="pin"');
  });

  it('locks every PIN for 15 minutes after 5 wrong PINs in 15 minutes, and logs one line', async () => {
    const s = await start();
    for (let i = 0; i < 4; i++) {
      expect((await s.login('000000')).status).toBe(401);
      s.clock.t += MIN;
    }
    const fifth = await s.login('000000');
    expect(fifth.status).toBe(429);
    expect(await fifth.text()).toContain('Too many wrong PINs.');
    expect(s.err).toEqual(['2026-12-01T00:04:00.000Z flarealoy web: 5 wrong PINs in 15 minutes; every PIN is refused until 2026-12-01T00:19:00.000Z']);
    s.clock.t += 14 * MIN;
    const locked = await s.login(PIN);
    expect(locked.status).toBe(429);
    expect(locked.headers.get('set-cookie')).toBeNull();
    s.clock.t += MIN;
    expect((await s.login(PIN)).status).toBe(303);
    expect(s.err).toHaveLength(1);
  });

  it('forgets a wrong PIN after 15 minutes', async () => {
    const s = await start();
    for (let i = 0; i < 4; i++) expect((await s.login('000000')).status).toBe(401);
    s.clock.t += 15 * MIN;
    expect((await s.login('000000')).status).toBe(401);
    expect(s.err).toEqual([]);
  });

  it('a correct PIN sets the session cookie without Secure over plain HTTP, and redirects 303 to /', async () => {
    const s = await start();
    const res = await s.login(PIN);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^flarealoy_session=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000$/);
    const page = await s.get('/', { headers: { cookie: cookie.split(';')[0] ?? '' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('flarealoy');
    expect(html).not.toContain('name="pin"');
  });

  it('serves the account page and the service page in the shared shell with a session', async () => {
    const s = await start(pages);
    const cookie = await s.session();
    const account = await s.get('/account/acc-0001', { headers: { cookie } });
    expect(account.status).toBe(200);
    expect(account.headers.get('cache-control')).toBe('no-store');
    const accountHtml = await account.text();
    expect(accountHtml).toContain('<main id="page" class="page" data-page="account" data-account="acc-0001">');
    expect(accountHtml).toContain('<h1 id="page-title" class="page-title">example-shop</h1>');
    expect(accountHtml).toContain('id="service-status"');
    const service = await s.get('/service', { headers: { cookie } });
    expect(service.status).toBe(200);
    const serviceHtml = await service.text();
    expect(serviceHtml).toContain('data-page="service"');
    expect(serviceHtml).toContain('id="service-status"');
  });

  it('renders the tab of the query on the account page', async () => {
    const s = await start(pages);
    const cookie = await s.session();
    const html = await (await s.get('/account/acc-0001?tab=zones', { headers: { cookie } })).text();
    expect(html).toContain('<a class="tab" href="?tab=zones" aria-current="page">');
    expect(html).toContain('<p class="panel-subtitle">1 zone of example-shop</p>');
    expect(html).toContain('<span>example.com</span>');
    expect(html).not.toContain('range-picker');
  });

  it('shows the PIN screen on the account page and the service page without a session', async () => {
    const s = await start(pages);
    for (const path of ['/account/acc-0001', '/service']) {
      const res = await s.get(path);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html, path).toContain('<form method="post" action="/login">');
      expect(html, path).not.toContain('example-shop');
    }
  });

  it('gives 404 and the not-found page in the shell to an account ID that does not exist', async () => {
    const s = await start(pages);
    const cookie = await s.session();
    for (const path of ['/account/acc-9999', '/account/%E0%A4%A']) {
      const res = await s.get(path, { headers: { cookie } });
      expect(res.status, path).toBe(404);
    }
    const html = await (await s.get('/account/acc-9999', { headers: { cookie } })).text();
    expect(html).toContain('data-page="not-found"');
    expect(html).toContain('Page not found');
    expect(html).toContain('id="service-status"');
  });

  it('adds Secure to the cookie when the request came over HTTPS (X-Forwarded-Proto: https)', async () => {
    const s = await start();
    const res = await s.login(PIN, { 'x-forwarded-proto': 'https' });
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toMatch(/; Max-Age=2592000; Secure$/);
  });

  describe('POST /api/run', () => {
    const RUN: JobRun = { job: 'usage.check', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:07.000Z', status: 'ok', error: null };

    function runner(result: JobRun | 'stopped' = RUN): JobRunner & { asked: string[] } {
      const asked: string[] = [];
      return { asked, jobs: () => ['security.diff', 'usage.check'], request: async (name) => (asked.push(name), result === 'stopped' ? undefined : result) };
    }

    const post = (s: Awaited<ReturnType<typeof start>>, cookie: string, body: string, headers: Record<string, string> = {}) =>
      s.get('/api/run', { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body });

    it('runs a job for a session and answers with the run, never cached, with one log line', async () => {
      const jobs = runner();
      const s = await start({ jobs });
      const cookie = await s.session();
      const res = await post(s, cookie, JSON.stringify({ job: 'usage.check' }), { origin: s.base });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ run: RUN });
      expect(jobs.asked).toEqual(['usage.check']);
      expect(s.out).toContain('2026-12-01T00:00:00.000Z flarealoy web: run now: usage.check');
    });

    it('gives 401 without a session and runs nothing', async () => {
      const jobs = runner();
      const s = await start({ jobs });
      const res = await post(s, '', JSON.stringify({ job: 'usage.check' }));
      expect(res.status).toBe(401);
      expect(jobs.asked).toEqual([]);
    });

    it('refuses a form body (415) and a request from another origin (403)', async () => {
      const jobs = runner();
      const s = await start({ jobs });
      const cookie = await s.session();
      const form = await post(s, cookie, 'job=usage.check', { 'content-type': 'application/x-www-form-urlencoded' });
      expect(form.status).toBe(415);
      const other = await post(s, cookie, JSON.stringify({ job: 'usage.check' }), { origin: 'https://evil.example.com' });
      expect(other.status).toBe(403);
      expect(jobs.asked).toEqual([]);
    });

    it('gives 400 to a body that is not JSON or has no job name, and 404 to an unknown job', async () => {
      const jobs = runner();
      const s = await start({ jobs });
      const cookie = await s.session();
      expect((await post(s, cookie, '{')).status).toBe(400);
      expect((await post(s, cookie, JSON.stringify({}))).status).toBe(400);
      const unknown = await post(s, cookie, JSON.stringify({ job: 'core.nothing' }));
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'no job core.nothing' });
      expect(jobs.asked).toEqual([]);
    });

    it('gives 404 when the server has no jobs, and 503 when the service stopped before the run ended', async () => {
      const none = await start();
      const cookie = await none.session();
      expect((await post(none, cookie, JSON.stringify({ job: 'usage.check' }))).status).toBe(404);
      await server?.close();
      const stopped = await start({ jobs: runner('stopped') });
      const res = await post(stopped, await stopped.session(), JSON.stringify({ job: 'usage.check' }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'the service stopped before the run ended' });
    });
  });

  // Plan 0008 phase 6: the plan control of the Settings tab.
  describe('POST /api/account-plan', () => {
    const ID = '0123456789abcdef0123456789abcdef';

    function store() {
      const db = openDatabase(MEMORY);
      const accounts = accountStore(db);
      accounts.add({ accountId: ID, label: 'example-shop', plan: 'free', tokenEnv: null });
      accounts.planDetected(ID, { plan: 'paid', periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' }, '2026-11-30T10:00:00.000Z');
      return { db, accounts };
    }

    const post = (s: Awaited<ReturnType<typeof start>>, cookie: string, body: string, headers: Record<string, string> = {}) =>
      s.get('/api/account-plan', { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body });

    it('sets the plan by hand for a session, writes core_accounts only, with one log line, never cached', async () => {
      const { db, accounts } = store();
      const s = await start({ accounts });
      const cookie = await s.session();
      const res = await post(s, cookie, JSON.stringify({ accountId: ID, plan: 'free' }), { origin: s.base });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ accountId: ID, plan: 'free', planSource: 'manual' });
      expect(accounts.get(ID)).toMatchObject({ plan: 'free', planSource: 'manual', detectedPlan: 'paid', planCheckedAt: '2026-11-30T10:00:00.000Z' });
      expect(s.out).toContain(`2026-12-01T00:00:00.000Z flarealoy web: plan of example-shop (${ID}): free (manual)`);
      // Back to auto: the plan stays until the next detection, which the cleared check time marks.
      const auto = await post(s, cookie, JSON.stringify({ accountId: ID, plan: 'auto' }));
      expect(auto.status).toBe(200);
      expect(await auto.json()).toEqual({ accountId: ID, plan: 'free', planSource: 'auto' });
      expect(accounts.get(ID)).toMatchObject({ plan: 'free', planSource: 'auto', planCheckedAt: null });
      expect(s.out).toContain(`2026-12-01T00:00:00.000Z flarealoy web: plan of example-shop (${ID}): auto`);
      db.close();
    });

    it('gives 401 without a session and changes nothing', async () => {
      const { db, accounts } = store();
      const s = await start({ accounts });
      const res = await post(s, '', JSON.stringify({ accountId: ID, plan: 'paid' }));
      expect(res.status).toBe(401);
      expect(accounts.get(ID)).toMatchObject({ plan: 'paid', planSource: 'auto' });
      db.close();
    });

    it('refuses a request from another origin (403) and a form body (415)', async () => {
      const { db, accounts } = store();
      const s = await start({ accounts });
      const cookie = await s.session();
      expect((await post(s, cookie, JSON.stringify({ accountId: ID, plan: 'paid' }), { origin: 'https://evil.example.com' })).status).toBe(403);
      expect((await post(s, cookie, `accountId=${ID}&plan=paid`, { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
      expect(accounts.get(ID)).toMatchObject({ plan: 'paid', planSource: 'auto' });
      db.close();
    });

    it('gives 400 to a body that is not JSON, has no account ID or has a bad plan, and 404 to an unknown account', async () => {
      const { db, accounts } = store();
      const s = await start({ accounts });
      const cookie = await s.session();
      expect((await post(s, cookie, '{')).status).toBe(400);
      expect((await post(s, cookie, JSON.stringify({ plan: 'paid' }))).status).toBe(400);
      const bad = await post(s, cookie, JSON.stringify({ accountId: ID, plan: 'pro' }));
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: 'the plan is auto, free or paid, got: pro' });
      const unknown = await post(s, cookie, JSON.stringify({ accountId: 'fedcba9876543210fedcba9876543210', plan: 'paid' }));
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'no account fedcba9876543210fedcba9876543210' });
      expect(accounts.get(ID)).toMatchObject({ plan: 'paid', planSource: 'auto' });
      expect(s.out.filter((l) => l.includes('plan of'))).toEqual([]);
      db.close();
    });

    it('gives 404 when the server has no account store, and 405 to a GET', async () => {
      const s = await start();
      const cookie = await s.session();
      expect((await post(s, cookie, JSON.stringify({ accountId: ID, plan: 'paid' }))).status).toBe(404);
      const get = await s.get('/api/account-plan');
      expect(get.status).toBe(405);
      expect(get.headers.get('allow')).toBe('POST');
    });
  });

  it('gives 401 JSON on /api/overview without a session, and the overview with one, never cached', async () => {
    const s = await start({ overview: (now) => ({ at: now.toISOString() }) });
    const none = await s.get('/api/overview');
    expect(none.status).toBe(401);
    expect(none.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(none.headers.get('cache-control')).toBe('no-store');
    expect(await none.json()).toEqual({ error: 'no session' });
    const cookie = await s.session();
    const ok = await s.get('/api/overview', { headers: { cookie } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({ at: '2026-12-01T00:00:00.000Z' });
  });

  it('ends a session after 30 days', async () => {
    const s = await start();
    const cookie = await s.session();
    s.clock.t += 30 * 24 * 60 * MIN;
    expect((await s.get('/api/overview', { headers: { cookie } })).status).toBe(401);
  });

  it('logout ends the session, clears the cookie and redirects 303 to /', async () => {
    const s = await start();
    const cookie = await s.session();
    const res = await s.get('/logout', { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('set-cookie')).toBe('flarealoy_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    expect((await s.get('/api/overview', { headers: { cookie } })).status).toBe(401);
  });

  it('gives 405 with an Allow header to a method the route does not take', async () => {
    const s = await start();
    const put = await s.get('/', { method: 'PUT' });
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET');
    const post = await s.get('/api/overview', { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET');
    const login = await s.get('/login');
    expect(login.status).toBe(405);
    expect(login.headers.get('allow')).toBe('POST');
    expect((await s.get('/', { method: 'DELETE' })).status).toBe(405);
    for (const path of ['/account/acc-0001', '/service']) {
      const res = await s.get(path, { method: 'PUT' });
      expect(res.status, path).toBe(405);
      expect(res.headers.get('allow'), path).toBe('GET');
    }
  });

  it('gives 404 to an unknown path and to an asset when no asset folder is set', async () => {
    const s = await start();
    expect((await s.get('/nope')).status).toBe(404);
    expect((await s.get('/assets/app.js')).status).toBe(404);
  });

  it('serves an asset from the first of several asset folders that has it, with its content type', async () => {
    const first = mkdtempSync(join(tmpdir(), 'flarealoy-assets-a-'));
    const second = mkdtempSync(join(tmpdir(), 'flarealoy-assets-b-'));
    try {
      writeFileSync(join(first, 'app.js'), 'export {};\n');
      writeFileSync(join(second, 'app.js'), 'not served\n');
      writeFileSync(join(second, 'chart.css'), '.c{}\n');
      const s = await start({ assetsDir: [first, second] });
      const js = await s.get('/assets/app.js');
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(await js.text()).toBe('export {};\n');
      const css = await s.get('/assets/chart.css');
      expect(css.status).toBe(200);
      expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect((await s.get('/assets/missing.js')).status).toBe(404);
      expect((await s.get('/assets/..%2Fapp.js')).status).toBe(404);
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
    }
  });

  it('gives 500 and logs one line when a handler fails, and keeps serving', async () => {
    const s = await start({
      overview: () => {
        throw new Error('boom');
      },
    });
    const cookie = await s.session();
    const res = await s.get('/api/overview', { headers: { cookie } });
    expect(res.status).toBe(500);
    expect(s.err).toEqual(['2026-12-01T00:00:00.000Z flarealoy web: GET /api/overview failed: boom']);
    expect((await s.get('/')).status).toBe(200);
  });

  it('returns undefined and logs one line when the port cannot open', async () => {
    const first = await start();
    const c = capture();
    const second = await startWebServer({ pin: PIN, port: (server as WebServer).port, host: '127.0.0.1', now: () => new Date(T0), log: c.log });
    expect(second).toBeUndefined();
    expect(c.err).toHaveLength(1);
    expect(c.err[0]).toMatch(/^2026-12-01T00:00:00.000Z flarealoy web: cannot listen on 127\.0\.0\.1:\d+ \(EADDRINUSE\); the jobs run without the web page$/);
    expect((await first.get('/')).status).toBe(200);
  });
});
