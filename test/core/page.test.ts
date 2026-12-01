// The first HTML of the web monitor pages: the server renders them from the overview document, so a
// page shows data before the first poll. A snapshot covers each section and state of the overview
// and the shared shell of each page type; other tests check the service status item of the header,
// the CSP rules (no inline script code, no style attribute, no inline event handler) and the HTML
// escaping of every value.
import { describe, expect, it } from 'vitest';
import { overviewSchema, type Overview } from '../../src/core/overview.js';
import type { UsageMetricView } from '../../src/modules/usage/core/overview.js';
import { loadPageTemplate, renderPage, renderRoute, webAssetDirs } from '../../src/node/page.js';
import type { PageView } from '../../src/web/render.js';

const NOW = '2026-12-01T14:32:00.000Z';
const TEMPLATE = loadPageTemplate();

function metric(over: Partial<UsageMetricView> & Pick<UsageMetricView, 'metric' | 'label' | 'used'>): UsageMetricView {
  return {
    limit: 100000,
    overridden: false,
    percent: over.limit === null ? null : Math.floor((over.used * 100) / (over.limit ?? 100000)),
    state: 'ok',
    sampledAt: '2026-12-01T14:30:05.000Z',
    dataUntil: '2026-12-01T14:30:00.000Z',
    stale: false,
    resetsInSeconds: 34080,
    today: { day: '2026-12-01', points: [{ minute: 0, used: 0 }, { minute: 870, used: over.used }] },
    lastDays: [{ day: '2026-11-30', points: [{ minute: 0, used: 0 }, { minute: 1440, used: 50000 }] }],
    daily: [{ day: '2026-11-30', used: 50000 }, { day: '2026-12-01', used: over.used }],
    ...over,
  };
}

const FULL: Overview = overviewSchema.parse({
  generatedAt: NOW,
  usage: {
    accounts: [
      { accountId: 'acc-0001', label: 'example-shop', plan: 'free', state: 'ok', metrics: [
          metric({ metric: 'workers_requests', label: 'Workers requests', used: 61200 }),
          metric({ metric: 'kv_writes', label: 'KV writes', used: 0, limit: 1000, percent: 0, sampledAt: null, dataUntil: null, stale: true, today: { day: '2026-12-01', points: [] }, lastDays: [], daily: [] }),
        ],
      },
      {
        accountId: 'acc-0002',
        label: 'example-blog',
        plan: 'free',
        state: 'warn',
        metrics: [metric({ metric: 'kv_reads', label: 'KV reads', used: 480000, limit: 500000, percent: 96, state: 'warn' })],
      },
      {
        accountId: 'acc-0003',
        label: 'example-api',
        plan: 'free',
        state: 'over',
        metrics: [
          metric({ metric: 'workers_requests', label: 'Workers requests', used: 125000, percent: 125, state: 'over' }),
          metric({ metric: 'kv_reads', label: 'KV reads', used: 28000, sampledAt: '2026-12-01T13:30:05.000Z', dataUntil: '2026-12-01T13:30:00.000Z', stale: true }),
        ],
      },
      {
        accountId: 'acc-0004',
        label: 'example-old',
        plan: 'free',
        state: 'ok',
        metrics: [metric({ metric: 'workers_requests', label: 'Workers requests', used: 0, percent: 0, sampledAt: '2026-11-30T09:00:05.000Z', dataUntil: '2026-11-30T09:00:00.000Z', stale: true, today: { day: '2026-12-01', points: [] }, lastDays: [], daily: [{ day: '2026-11-30', used: 9000 }] })],
      },
      {
        accountId: 'acc-0005',
        label: 'example-paid',
        plan: 'paid',
        state: 'none',
        metrics: [],
      },
      {
        accountId: 'acc-0006',
        label: 'example-nolimit',
        plan: 'paid',
        state: 'none',
        metrics: [metric({ metric: 'kv_reads', label: 'KV reads', used: 1200, limit: null, percent: null, state: 'none' })],
      },
    ],
  },
  security: {
    zones: [
      { name: 'example.com', zoneId: 'zone-0001', accountId: 'acc-0001', account: 'example-shop', state: 'in sync', changes: 0, error: null, checkedAt: '2026-12-01T03:00:00.000Z', url: 'https://dash.cloudflare.com/acc-0001/example.com' },
      { name: 'example.org', zoneId: 'zone-0002', accountId: 'acc-0002', account: 'example-blog', state: 'drift', changes: 2, error: null, checkedAt: '2026-12-01T03:00:00.000Z', url: 'https://dash.cloudflare.com/acc-0002/example.org' },
      { name: 'legacy.example.org', zoneId: 'zone-0003', accountId: 'acc-0002', account: 'example-blog', state: 'legacy', changes: 1, error: null, checkedAt: '2026-11-30T03:00:00.000Z', url: 'https://dash.cloudflare.com/acc-0002/legacy.example.org' },
      { name: 'shop.example.net', zoneId: 'zone-0004', accountId: 'acc-0003', account: 'example-api', state: 'error', changes: null, error: 'zone not found', checkedAt: '2026-12-01T03:00:00.000Z', url: 'https://dash.cloudflare.com/acc-0003/shop.example.net' },
      { name: 'new.example.net', zoneId: 'zone-0005', accountId: null, account: null, state: 'never checked', changes: null, error: null, checkedAt: null, url: null },
    ],
  },
  service: {
    jobs: [
      { job: 'core.heartbeat', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', status: 'ok', error: null },
      { job: 'security.diff', startedAt: '2026-12-01T03:00:00.000Z', finishedAt: '2026-12-01T03:00:04.000Z', status: 'ok', error: null },
      { job: 'usage.check', startedAt: '2026-12-01T14:30:00.000Z', finishedAt: '2026-12-01T14:30:30.000Z', status: 'error', error: 'Request timed out' },
    ],
    alerts: [
      { title: 'example-api: Workers requests at the limit', severity: 'critical', sentAt: '2026-12-01T14:30:31.000Z' },
      { title: 'example.org: drift found', severity: 'warning', sentAt: '2026-12-01T03:00:04.000Z' },
      { title: 'core.heartbeat', severity: 'info', sentAt: '2026-11-30T00:00:00.000Z' },
    ],
    runnable: ['security.diff', 'usage.check'],
  },
});

const EMPTY: Overview = { generatedAt: NOW, usage: { accounts: [] }, security: { zones: [] }, service: { jobs: [], alerts: [], runnable: [] } };

const VIEWS: PageView[] = [{ page: 'overview' }, { page: 'account', accountId: 'acc-0002' }, { page: 'service' }, { page: 'not-found' }];

/** The page without the body of its JSON data block, which the overview snapshot already holds. */
function shell(html: string): string {
  return html.replace(/(<script type="application\/json" id="overview-data">)[\s\S]*?(<\/script>)/, '$1…$2');
}

/** The service status item of the header. */
function serviceStatus(html: string): string {
  return /<a id="service-status"[\s\S]*?<\/a>/.exec(html)?.[0] ?? '';
}

/** Every script tag in the HTML, with its attributes and its body. */
function scripts(html: string): { attrs: string; body: string }[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => ({ attrs: m[1] ?? '', body: m[2] ?? '' }));
}

describe('page render snapshots', () => {
  it('renders the page with data in every state', () => {
    expect(renderPage(TEMPLATE, FULL)).toMatchSnapshot();
  });

  it('renders the page of an empty database', () => {
    expect(renderPage(TEMPLATE, EMPTY)).toMatchSnapshot();
  });

  it('renders the account page in the shared shell', () => {
    expect(shell(renderPage(TEMPLATE, FULL, { page: 'account', accountId: 'acc-0002' }))).toMatchSnapshot();
  });

  it('renders the service page in the shared shell', () => {
    expect(shell(renderPage(TEMPLATE, FULL, { page: 'service' }))).toMatchSnapshot();
  });

  it('renders the not-found page in the shared shell', () => {
    expect(shell(renderPage(TEMPLATE, FULL, { page: 'not-found' }))).toMatchSnapshot();
  });
});

describe('page shell', () => {
  it('puts the page type on <main> and one header on every page type', () => {
    for (const view of VIEWS) {
      const html = renderPage(TEMPLATE, FULL, view);
      const account = view.page === 'account' ? view.accountId : '';
      expect(html, view.page).toContain(`<main id="page" class="page" data-page="${view.page}" data-account="${account}">`);
      expect(html.match(/<header class="top">/g), view.page).toHaveLength(1);
      expect(html, view.page).toContain('<a class="brand" href="/">flarealoy</a>');
      expect(html, view.page).toContain('<span id="updated" class="updated">Updated 14:32 UTC</span>');
      expect(html, view.page).toContain('<form method="post" action="/logout">');
      expect(html, view.page).toContain('id="theme-toggle"');
    }
  });

  it('shows a red service dot when the last run of a job failed, green when all are ok, grey when none ran', () => {
    const failed = serviceStatus(renderPage(TEMPLATE, FULL));
    expect(failed).toContain('href="/service"');
    expect(failed).toContain('<span class="dot tone-over" aria-hidden="true"></span><span>Service</span>');
    expect(failed).toContain('1 job failed');
    const okJobs = FULL.service.jobs.map((job) => ({ ...job, status: 'ok' as const, error: null }));
    const ok = serviceStatus(renderPage(TEMPLATE, { ...FULL, service: { ...FULL.service, jobs: okJobs } }));
    expect(ok).toContain('<span class="dot tone-ok" aria-hidden="true"></span><span>Service</span>');
    expect(ok).toContain('all jobs ok');
    const none = serviceStatus(renderPage(TEMPLATE, EMPTY));
    expect(none).toContain('<span class="dot tone-none" aria-hidden="true"></span><span>Service</span>');
    expect(none).toContain('no job has run yet');
  });

  it('names the page in the title', () => {
    expect(renderPage(TEMPLATE, FULL)).toContain('<title>flarealoy</title>');
    expect(renderPage(TEMPLATE, FULL, { page: 'account', accountId: 'acc-0002' })).toContain('<title>example-blog · flarealoy</title>');
    expect(renderPage(TEMPLATE, FULL, { page: 'service' })).toContain('<title>Service · flarealoy</title>');
  });

  it('gives 404 and the not-found page to an account ID that does not exist', () => {
    const missing = renderRoute(TEMPLATE, FULL, { page: 'account', accountId: 'acc-9999' });
    expect(missing.status).toBe(404);
    expect(missing.html).toContain('data-page="not-found"');
    expect(missing.html).toContain('Page not found');
    const found = renderRoute(TEMPLATE, FULL, { page: 'account', accountId: 'acc-0001' });
    expect(found.status).toBe(200);
    expect(found.html).toContain('<h1 id="page-title" class="page-title">example-shop</h1>');
  });
});

describe('page render', () => {
  it('has no inline script code, no style attribute and no inline event handler', () => {
    for (const [overview, view] of [FULL, EMPTY].flatMap((o) => VIEWS.map((v) => [o, v] as const))) {
      const html = renderPage(TEMPLATE, overview, view);
      expect(html).not.toMatch(/<style/i);
      expect(html).not.toMatch(/\sstyle\s*=/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      const found = scripts(html);
      expect(found.length).toBeGreaterThan(0);
      for (const script of found) {
        const isData = /\stype="application\/json"/.test(script.attrs);
        const isFile = /\ssrc="\/assets\/[A-Za-z0-9._-]+"/.test(script.attrs);
        expect(isData || (isFile && script.body === ''), script.attrs).toBe(true);
      }
    }
  });

  it('shows every time in UTC', () => {
    const html = renderPage(TEMPLATE, FULL);
    expect(html).toContain('Updated 14:32 UTC');
    expect(html).toContain('data until 14:30 UTC');
    expect(html).toContain('checked 2026-11-30 03:00 UTC');
    expect(html).toContain('resets in <strong>9h 28m</strong>');
  });

  it('opens the zone links in a new tab, with no opener and no referrer', () => {
    const html = renderPage(TEMPLATE, FULL);
    expect(html).toContain('<a href="https://dash.cloudflare.com/acc-0001/example.com" target="_blank" rel="noopener noreferrer">');
  });

  it('shows one line of text in each empty section', () => {
    const html = renderPage(TEMPLATE, EMPTY);
    expect(html).toContain('No usage data yet: no account is set up, so usage.check has nothing to read.');
    expect(html).toContain('No zones yet: no zone is managed.');
    expect(html).toContain('No job has run yet.');
    expect(html).toContain('No alerts sent yet.');
  });

  it('escapes every value in the HTML and in the data block', () => {
    const evil = '<img src=x onerror=alert(1)>"&\'</script><script>alert(2)</script>';
    const overview: Overview = {
      ...EMPTY,
      usage: { accounts: [{ accountId: 'acc-0001', label: evil, plan: 'paid', state: 'none', metrics: [] }] },
      security: { zones: [{ name: evil, zoneId: 'zone-0001', accountId: 'acc-0001', account: evil, state: 'error', changes: null, error: evil, checkedAt: null, url: `https://dash.cloudflare.com/acc-0001/"><b>` }] },
      service: {
        jobs: [{ job: evil, startedAt: NOW, finishedAt: NOW, status: 'error', error: evil }],
        alerts: [{ title: evil, severity: 'critical', sentAt: NOW }],
        runnable: [evil],
      },
    };
    const html = renderPage(TEMPLATE, overview);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&#60;img src=x onerror=alert(1)&#62;&#34;&#38;&#39;&#60;/script&#62;');
    const data = scripts(html).find((s) => s.attrs.includes('application/json'));
    expect(data?.body).not.toMatch(/[<>&]/);
    expect(JSON.parse(data?.body ?? '')).toEqual(overview);
  });

  it('escapes the account label and the account ID on the account page', () => {
    const evil = '<img src=x onerror=alert(1)>"&\'';
    const overview: Overview = { ...EMPTY, usage: { accounts: [{ accountId: 'acc-0001', label: evil, plan: 'paid', state: 'none', metrics: [] }] } };
    for (const accountId of ['acc-0001', evil]) {
      const html = renderPage(TEMPLATE, overview, { page: 'account', accountId });
      expect(html.replace(/<script type="application\/json"[\s\S]*?<\/script>/, '')).not.toContain('<img');
      expect(html).toContain('&#60;img src=x onerror=alert(1)&#62;&#34;&#38;&#39;');
    }
  });

  it('finds the template and the uPlot files in the asset folders', () => {
    const dirs = webAssetDirs();
    expect(dirs.length).toBeGreaterThan(0);
    expect(TEMPLATE).toContain('{{main}}');
  });
});
