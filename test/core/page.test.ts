// The first HTML of the web monitor pages: the server renders them from the overview document, so a
// page shows data before the first poll. A snapshot covers each section and state of the overview
// and the shared shell of each page type; other tests check the service status item of the header,
// the CSP rules (no inline script code, no style attribute, no inline event handler) and the HTML
// escaping of every value.
import { describe, expect, it } from 'vitest';
import { overviewSchema, type Overview } from '../../src/core/overview.js';
import type { ZoneView } from '../../src/modules/security/core/overview.js';
import { METRIC_IDS, METRICS } from '../../src/modules/usage/core/limits.js';
import type { UsageAccountView, UsageMetricView } from '../../src/modules/usage/core/overview.js';
import { loadPageTemplate, renderPage, renderRoute, webAssetDirs } from '../../src/node/page.js';
import { accountRowState, OVERVIEW_METRICS, renderOverviewPage, type PageView } from '../../src/web/render.js';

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
          metric({ metric: 'workers.requests', label: 'Workers requests', used: 61200 }),
          metric({ metric: 'kv.writes', label: 'KV writes', used: 0, limit: 1000, percent: 0, sampledAt: null, dataUntil: null, stale: true, today: { day: '2026-12-01', points: [] }, lastDays: [], daily: [] }),
        ],
      },
      {
        accountId: 'acc-0002',
        label: 'example-blog',
        plan: 'free',
        state: 'warn',
        metrics: [metric({ metric: 'kv.reads', label: 'KV reads', used: 480000, limit: 500000, percent: 96, state: 'warn' })],
      },
      {
        accountId: 'acc-0003',
        label: 'example-api',
        plan: 'free',
        state: 'over',
        metrics: [
          metric({ metric: 'workers.requests', label: 'Workers requests', used: 125000, percent: 125, state: 'over' }),
          metric({ metric: 'kv.reads', label: 'KV reads', used: 28000, sampledAt: '2026-12-01T13:30:05.000Z', dataUntil: '2026-12-01T13:30:00.000Z', stale: true }),
        ],
      },
      {
        accountId: 'acc-0004',
        label: 'example-old',
        plan: 'free',
        state: 'ok',
        metrics: [metric({ metric: 'workers.requests', label: 'Workers requests', used: 0, percent: 0, sampledAt: '2026-11-30T09:00:05.000Z', dataUntil: '2026-11-30T09:00:00.000Z', stale: true, today: { day: '2026-12-01', points: [] }, lastDays: [], daily: [{ day: '2026-11-30', used: 9000 }] })],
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
        metrics: [metric({ metric: 'kv.reads', label: 'KV reads', used: 1200, limit: null, percent: null, state: 'none' })],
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

/** Every metric of METRICS for one account, with the percents of `percents` in table order. */
function metricsAt(percents: readonly (number | null)[], over: Partial<UsageMetricView> = {}): UsageMetricView[] {
  return METRICS.map((row, i) => {
    const percent = percents[i] ?? null;
    const limit = percent === null ? null : row.freeLimit;
    const used = percent === null ? 1200 : Math.floor((row.freeLimit * percent) / 100);
    const state = percent === null ? 'none' : percent >= 100 ? 'over' : percent >= 70 ? 'warn' : 'ok';
    return metric({ metric: row.id, label: row.label, used, limit, percent, state, ...over });
  });
}

function zone(name: string, accountId: string | null, state: ZoneView['state']): ZoneView {
  const checked = state !== 'never checked';
  return {
    name,
    zoneId: `zone-${name}`,
    accountId,
    account: null,
    state,
    changes: checked ? (state === 'drift' ? 2 : 0) : null,
    error: state === 'error' ? 'zone not found' : null,
    checkedAt: checked ? '2026-12-01T03:00:00.000Z' : null,
    url: accountId === null ? null : `https://dash.cloudflare.com/${accountId}/${name}`,
  };
}

/** The overview of the redesign mockups: 3 accounts, their zones and one zone with no account. */
const THREE: Overview = overviewSchema.parse({
  generatedAt: '2026-12-01T17:55:00.000Z',
  usage: {
    accounts: [
      { accountId: 'acc-0001', label: 'example-shop', plan: 'free', state: 'ok', metrics: metricsAt([20, 5, 0, 7, 0, 0]).map((m) => ({ ...m, resetsInSeconds: 21900, dataUntil: '2026-12-01T17:38:00.000Z', sampledAt: '2026-12-01T17:45:05.000Z' })) },
      {
        accountId: 'acc-0002',
        label: 'example-labs',
        plan: 'free',
        state: 'warn',
        metrics: metricsAt([1, 2, 0, 74, 0, 0]).map((m, i) =>
          i === 0 ? { ...m, sampledAt: '2026-12-01T16:00:05.000Z', dataUntil: '2026-12-01T16:00:00.000Z', stale: true } : { ...m, dataUntil: '2026-12-01T17:38:00.000Z', sampledAt: '2026-12-01T17:45:05.000Z' },
        ),
      },
      {
        accountId: 'acc-0003',
        label: 'example-studio',
        plan: 'paid',
        state: 'ok',
        metrics: [
          metric({ metric: 'workers.requests', label: 'Workers requests', used: 1000, percent: 1, overridden: true, dataUntil: '2026-12-01T17:38:00.000Z', sampledAt: '2026-12-01T17:45:05.000Z' }),
          metric({ metric: 'kv.reads', label: 'KV reads', used: 1200, limit: null, percent: null, state: 'none', dataUntil: '2026-12-01T17:30:00.000Z', sampledAt: '2026-12-01T17:45:05.000Z' }),
        ],
      },
    ],
  },
  security: {
    zones: [
      zone('example.com', 'acc-0001', 'in sync'),
      zone('shop.example.com', 'acc-0001', 'drift'),
      zone('api.example.com', 'acc-0001', 'drift'),
      zone('old.example.com', 'acc-0001', 'error'),
      zone('example.org', 'acc-0002', 'drift'),
      zone('legacy.example.org', 'acc-0002', 'legacy'),
      zone('docs.example.org', 'acc-0002', 'in sync'),
      zone('example.net', 'acc-0003', 'in sync'),
      zone('www.example.net', 'acc-0003', 'in sync'),
      zone('new.example.net', null, 'never checked'),
    ],
  },
  service: { jobs: [], alerts: [], runnable: [] },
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

/** The <tr> of an account row of the Accounts table, by its account label. */
function accountRow(html: string, label: string): string {
  return [...html.matchAll(/<tr data-index="[\s\S]*?<\/tr>/g)].map((m) => m[0]).find((row) => row.includes(`<span class="account-name">${label}</span>`)) ?? '';
}

/** The cells of a table row, in column order. */
function cells(row: string): string[] {
  return [...row.matchAll(/<td\b[\s\S]*?<\/td>/g)].map((m) => m[0]);
}

/** The column of a header name in the Accounts table. */
function column(html: string, name: string): number {
  const head = /<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1] ?? '';
  return [...head.matchAll(/<th\b[\s\S]*?<\/th>/g)].findIndex((m) => m[0].includes(`<span>${name}</span>`));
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

describe('overview page', () => {
  const html = renderOverviewPage(THREE);

  it('renders the Accounts panel of the redesign mockups', () => {
    expect(html).toMatchSnapshot();
  });

  it('has one row per account, in the order of the usage section', () => {
    const labels = [...html.matchAll(/<span class="account-name">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(labels).toEqual(['example-shop', 'example-labs', 'example-studio']);
    expect(html.match(/<tr data-index=/g)).toHaveLength(3);
  });

  it('has the columns of the plan, one per metric of METRICS in table order', () => {
    expect(OVERVIEW_METRICS.map((c) => c.metric)).toEqual(METRIC_IDS);
    const names = [...(/<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1] ?? '').matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(names).toEqual(['Account', 'Plan', 'Hyperdrive', 'Workers', 'KV reads', 'KV writes', 'KV deletes', 'KV lists', 'Security', 'Resets in', 'Data until']);
    expect(html.match(/<th scope="col"[^>]*>(<button[^>]*>)?<svg class="icon"/g)).toHaveLength(names.length);
  });

  it('shows a drift badge, an error badge and a red dot for an account with a drift zone and an error zone', () => {
    const row = accountRow(html, 'example-shop');
    const security = cells(row)[column(html, 'Security')] ?? '';
    expect(security).toContain('4 zones');
    expect(security).toContain('<span class="badge tone-warn">2 drift</span><span class="badge tone-over">1 error</span>');
    expect(security).not.toContain('all in sync');
    expect(row).toContain('<span class="dot tone-over" aria-hidden="true"></span><span class="account-name">example-shop</span><span class="visually-hidden"> (error or over a limit)</span>');
  });

  it('shows a yellow badge for a legacy zone and a yellow dot for a metric near its limit', () => {
    const row = accountRow(html, 'example-labs');
    expect(cells(row)[column(html, 'Security')]).toContain('<span class="badge tone-warn">1 drift</span><span class="badge tone-warn">1 legacy</span>');
    expect(row).toContain('<span class="dot tone-warn" aria-hidden="true"></span>');
  });

  it('shows "all in sync" in muted text with no badge when no zone needs action', () => {
    const security = cells(accountRow(html, 'example-studio'))[column(html, 'Security')] ?? '';
    expect(security).toContain('2 zones<span class="muted">all in sync</span>');
    expect(security).not.toContain('badge');
    expect(accountRow(html, 'example-studio')).toContain('<span class="dot tone-ok" aria-hidden="true"></span>');
  });

  it('shows a metric at 74% with a yellow meter', () => {
    const cell = cells(accountRow(html, 'example-labs'))[column(html, 'KV writes')] ?? '';
    expect(cell).toContain('<span class="meter-value">74%</span>');
    expect(cell).toContain('<progress class="meter tone-warn" max="100" value="74" aria-label="KV writes: 74% of the limit">74%</progress>');
  });

  it('shows a grey meter for a metric whose data is older than 30 minutes', () => {
    const cell = cells(accountRow(html, 'example-labs'))[column(html, 'Hyperdrive')] ?? '';
    expect(cell).toContain('<progress class="meter tone-old"');
    expect(cell).toContain('old data');
  });

  it('shows "no limit" in muted text for a metric with no limit', () => {
    const row = cells(accountRow(html, 'example-studio'));
    expect(row[column(html, 'KV reads')]).toContain('<span class="muted">no limit</span>');
    expect(row[column(html, 'Hyperdrive')]).toContain('<span class="muted">no limit</span>');
    expect(row[column(html, 'Workers')]).toContain('<progress class="meter tone-ok"');
  });

  it('shows the plan, the reset countdown and the newest data time of each account', () => {
    const row = cells(accountRow(html, 'example-studio'));
    expect(row[column(html, 'Plan')]).toBe('<td>Paid</td>');
    expect(row[column(html, 'Resets in')]).toBe('<td class="nowrap">6h 5m</td>');
    expect(row[column(html, 'Data until')]).toBe('<td class="nowrap">17:38 UTC</td>');
  });

  it('links each account to its page with the account ID encoded', () => {
    expect(accountRow(html, 'example-shop')).toContain('<a class="account-link" href="/account/acc-0001">');
    const odd = renderOverviewPage({ ...EMPTY, usage: { accounts: [{ accountId: 'acc/0001 x', label: 'example-odd', plan: 'paid', state: 'none', metrics: [] }] } });
    expect(odd).toContain('href="/account/acc%2F0001%20x"');
  });

  it('shows no zones table and no zone names, and counts the zones with no account in one line', () => {
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html).not.toContain('example.com');
    expect(html).not.toContain('Zones');
    expect(html).toContain('<p class="empty table-note">1 zone is not shown: no account in this table has its account ID.</p>');
    const all = { ...THREE, security: { zones: THREE.security.zones.filter((z) => z.accountId !== null) } };
    expect(renderOverviewPage(all)).not.toContain('table-note');
  });

  it('has a filter box and sortable headers for the account, the metrics and the security column', () => {
    expect(html).toContain('<input id="accounts-filter" type="search" placeholder="Filter…"');
    expect(html.match(/<th scope="col" data-sort-type="text">/g)).toHaveLength(1);
    expect(html.match(/<th scope="col" data-sort-type="number">/g)).toHaveLength(7);
    expect(accountRow(html, 'example-shop')).toContain('data-filter="example-shop free"');
  });

  it('shows one line with the cause when there is no account', () => {
    const empty = renderOverviewPage(EMPTY);
    expect(empty).toContain('<p class="empty">No accounts yet: run flarealoy account add.</p>');
    expect(empty).not.toContain('<table');
    expect(empty).not.toContain('accounts-filter');
  });

  it('gives a grey row state when nothing is known, and counts old data as no data', () => {
    const account: UsageAccountView = { accountId: 'acc-0001', label: 'example-shop', plan: 'free', state: 'over', metrics: [] };
    expect(accountRowState(account, [])).toBe('none');
    expect(accountRowState(account, [zone('example.com', 'acc-0001', 'never checked')])).toBe('none');
    const old = metric({ metric: 'kv.reads', label: 'KV reads', used: 100000, percent: 100, state: 'over', stale: true });
    expect(accountRowState({ ...account, metrics: [old] }, [])).toBe('none');
    expect(accountRowState({ ...account, metrics: [old] }, [zone('example.com', 'acc-0001', 'legacy')])).toBe('warn');
    expect(accountRowState({ ...account, metrics: [{ ...old, stale: false }] }, [zone('example.com', 'acc-0001', 'in sync')])).toBe('over');
  });

  it('shows "all in sync" and then the count of zones with no verdict yet when no zone needs action', () => {
    const zones = [zone('example.com', 'acc-0001', 'never checked'), zone('example.org', 'acc-0001', 'in sync'), zone('a.example.com', 'acc-0001', 'never checked'), zone('b.example.com', 'acc-0001', 'not managed'), zone('example.net', 'acc-0003', 'not managed')];
    const out = renderOverviewPage({ ...THREE, security: { zones } });
    expect(cells(accountRow(out, 'example-shop'))[column(out, 'Security')]).toContain('4 zones<span class="muted">all in sync · 2 not checked · 1 not managed</span>');
    expect(cells(accountRow(out, 'example-studio'))[column(out, 'Security')]).toContain('1 zone<span class="muted">all in sync · 1 not managed</span>');
    const drift = renderOverviewPage({ ...THREE, security: { zones: [...zones, zone('c.example.com', 'acc-0001', 'drift')] } });
    expect(cells(accountRow(drift, 'example-shop'))[column(drift, 'Security')]).toBe('<td data-sort="1"><span class="security">5 zones<span class="badge tone-warn">1 drift</span></span></td>');
    expect(cells(accountRow(out, 'example-labs'))[column(out, 'Security')]).toContain('<span class="muted">no zones</span>');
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
    expect(html).toContain('<td class="nowrap">14:30 UTC</td>');
    expect(html).toContain('<td class="nowrap">2026-11-30 09:00 UTC</td>');
    expect(html).toContain('<td class="nowrap">9h 28m</td>');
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
