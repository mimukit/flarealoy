// Plan 0008 phases 5 and 6: the plan pill, the Other column, the reset of each account, the period
// meters of a paid account on the overview and the Usage tab, and the Settings tab with the plan
// control. The overviews here go through overviewSchema, as the server's do.
import { describe, expect, it } from 'vitest';
import { overviewSchema, type Overview } from '../../src/core/overview.js';
import type { UsageAccountView, UsageMetricView } from '../../src/modules/usage/core/overview.js';
import { ACCOUNT_TABS, accountTab, renderAccountPage, renderOverviewPage } from '../../src/web/render.js';

const NOW = '2026-12-01T14:32:00.000Z';
const SAMPLED = { sampledAt: '2026-12-01T14:30:05.000Z', dataUntil: '2026-12-01T14:30:00.000Z', stale: false };
const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };

type MetricInput = Partial<UsageMetricView> & Pick<UsageMetricView, 'metric' | 'label' | 'used'>;

function metric(over: MetricInput): MetricInput {
  const limit = over.limit === undefined ? 100000 : over.limit;
  const percent = limit === null ? null : Math.floor((over.used * 100) / limit);
  const state = percent === null ? 'none' : percent >= 100 ? 'over' : percent >= 70 ? 'warn' : 'ok';
  return {
    limit,
    overridden: false,
    percent,
    state,
    ...SAMPLED,
    resetsInSeconds: 34080,
    today: { day: '2026-12-01', points: [{ minute: 0, used: 0 }, { minute: 870, used: Math.min(over.used, 5000) }] },
    lastDays: [],
    daily: [{ day: '2026-12-01', used: Math.min(over.used, 5000) }],
    ...over,
  };
}

/** The six overview columns of a free account at low use, and the other metrics of `others`. */
function freeMetrics(others: MetricInput[]): MetricInput[] {
  return [
    metric({ metric: 'hyperdrive.queries', label: 'Hyperdrive queries', used: 30000 }),
    metric({ metric: 'workers.requests', label: 'Workers requests', used: 24000 }),
    metric({ metric: 'kv.reads', label: 'KV reads', used: 17000 }),
    metric({ metric: 'kv.writes', label: 'KV writes', used: 350, limit: 1000 }),
    metric({ metric: 'kv.deletes', label: 'KV deletes', used: 120, limit: 1000 }),
    metric({ metric: 'kv.lists', label: 'KV lists', used: 40, limit: 1000 }),
    ...others,
  ];
}

/** The metrics of a paid account: period totals against the included amounts. */
function paidMetrics(): MetricInput[] {
  const period = { kind: 'period' as const, resetsInSeconds: 1_848_480 };
  return [
    metric({ ...period, metric: 'hyperdrive.queries', label: 'Hyperdrive queries', used: 2_400_000, limit: null, cost: null }),
    metric({ ...period, metric: 'workers.requests', label: 'Workers requests', used: 12_000_000, limit: 10_000_000, cost: 0.6 }),
    metric({ ...period, metric: 'kv.reads', label: 'KV reads', used: 2_800_000, limit: 10_000_000, cost: 0 }),
    metric({ ...period, metric: 'kv.writes', label: 'KV writes', used: 310_000, limit: 1_000_000, cost: 0 }),
    metric({ ...period, metric: 'kv.deletes', label: 'KV deletes', used: 120_000, limit: 1_000_000, cost: 0 }),
    metric({ ...period, metric: 'kv.lists', label: 'KV lists', used: 80_000, limit: 1_000_000, cost: 0 }),
    metric({ ...period, metric: 'workers.cpu', label: 'Workers CPU time', unit: 'ms', used: 872_247, limit: 30_000_000, cost: 0 }),
    metric({ ...period, metric: 'd1.rows_written', label: 'D1 rows written', used: 37_500_000, limit: 50_000_000, cost: 0 }),
    metric({ ...period, metric: 'd1.storage', label: 'D1 storage', unit: 'bytes', gauge: true, used: 73_728, limit: 5_000_000_000, cost: 0 }),
    metric({ ...period, metric: 'queues.operations', label: 'Queues operations', used: 263, limit: 1_000_000, cost: 0 }),
  ];
}

function account(over: Partial<UsageAccountView> & Pick<UsageAccountView, 'accountId' | 'label' | 'plan'>, metrics: MetricInput[]) {
  return { state: 'ok', resetsAt: '2026-12-02T00:00:00Z', ...over, metrics };
}

const FREE = account({ accountId: 'acc-free', label: 'example-free', plan: 'free', planCheckedAt: '2026-12-01T14:30:01.000Z', detectedPlan: 'free' }, freeMetrics([]));
const DETECTED = account(
  { accountId: 'acc-detected', label: 'example-detected', plan: 'paid', state: 'over', planSource: 'auto', detectedPlan: 'paid', planCheckedAt: '2026-12-01T14:30:01.000Z', ...PERIOD, resetsAt: PERIOD.periodEnd },
  paidMetrics(),
);
const MANUAL = account(
  { accountId: 'acc-manual', label: 'example-manual', plan: 'paid', state: 'over', planSource: 'manual', detectedPlan: 'free', planCheckedAt: '2026-12-01T14:30:01.000Z', resetsAt: '2027-01-01T00:00:00Z' },
  paidMetrics(),
);
const FAILED = account(
  { accountId: 'acc-failed', label: 'example-failed', plan: 'free', planSource: 'auto', detectedPlan: null, planError: 'HTTP 403: Billing: Read is missing from the token', planCheckedAt: null },
  freeMetrics([]),
);
const PENDING = account({ accountId: 'acc-pending', label: 'example-pending', plan: 'free', planSource: 'auto', detectedPlan: 'paid', planCheckedAt: null, ...PERIOD }, freeMetrics([]));

/** The Other column at 0%, 75% and 100%: D1, Durable Objects and Queues of free accounts. */
const OTHER_0 = account({ accountId: 'acc-o0', label: 'example-other-0', plan: 'free' }, freeMetrics([
  metric({ metric: 'd1.rows_read', label: 'D1 rows read', used: 0, limit: 5_000_000 }),
  metric({ metric: 'queues.operations', label: 'Queues operations', used: 0, limit: 10_000 }),
]));
const OTHER_75 = account({ accountId: 'acc-o75', label: 'example-other-75', plan: 'free', state: 'warn' }, freeMetrics([
  metric({ metric: 'd1.rows_read', label: 'D1 rows read', used: 400_000, limit: 5_000_000 }),
  metric({ metric: 'd1.storage', label: 'D1 storage', unit: 'bytes', gauge: true, used: 3_750_000_000, limit: 5_000_000_000 }),
  metric({ metric: 'do.requests', label: 'Durable Objects requests', used: 20_000 }),
]));
const OTHER_100 = account({ accountId: 'acc-o100', label: 'example-other-100', plan: 'free', state: 'over' }, freeMetrics([
  metric({ metric: 'd1.rows_read', label: 'D1 rows read', used: 400_000, limit: 5_000_000 }),
  metric({ metric: 'queues.operations', label: 'Queues operations', used: 10_000, limit: 10_000 }),
  // No data yet: never the top metric.
  metric({ metric: 'do.duration', label: 'Durable Objects duration', unit: 'GB-s', used: 0, limit: 13_000, sampledAt: null, dataUntil: null, stale: true }),
]));

const OVERVIEW: Overview = overviewSchema.parse({
  generatedAt: NOW,
  usage: { accounts: [FREE, DETECTED, MANUAL, FAILED, PENDING, OTHER_0, OTHER_75, OTHER_100] },
  security: { zones: [] },
  service: { jobs: [], alerts: [], runnable: [] },
});

const html = renderOverviewPage(OVERVIEW);

function row(label: string): string {
  return [...html.matchAll(/<tr data-index="[\s\S]*?<\/tr>/g)].map((m) => m[0]).find((r) => r.includes(`<span class="account-name">${label}</span>`)) ?? '';
}

function cells(r: string): string[] {
  return [...r.matchAll(/<td\b[\s\S]*?<\/td>/g)].map((m) => m[0]);
}

function column(name: string): number {
  const head = /<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1] ?? '';
  return [...head.matchAll(/<th\b[\s\S]*?<\/th>/g)].findIndex((m) => m[0].includes(`<span>${name}</span>`));
}

const cell = (label: string, name: string) => cells(row(label))[column(name)] ?? '';

/** The header panel of the account page: the title, the meta line and the tab bar. */
const head = (accountId: string, tab?: string) => /<section class="panel page-head[\s\S]*?<\/section>/.exec(renderAccountPage(OVERVIEW, accountId, tab))?.[0] ?? '';
/** The body of a tab: what follows the header panel. */
const tabBody = (accountId: string, tab: string) => renderAccountPage(OVERVIEW, accountId, tab).split('</section>\n').slice(1).join('</section>\n');

describe('the plan pill and the reset of each account', () => {
  it('renders the overview row of a free account', () => {
    expect(row('example-free')).toMatchSnapshot();
  });

  it('renders the overview row of a detected paid account', () => {
    expect(row('example-detected')).toMatchSnapshot();
  });

  it('renders the overview row of a manual paid account', () => {
    expect(row('example-manual')).toMatchSnapshot();
  });

  it('renders the overview row of an account with a detection error', () => {
    expect(row('example-failed')).toMatchSnapshot();
  });

  it('shows one neutral pill, Paid or Free, whatever the source', () => {
    expect(cell('example-free', 'Plan')).toBe('<td><span class="pill">Free</span></td>');
    expect(cell('example-detected', 'Plan')).toBe('<td><span class="pill">Paid</span></td>');
    expect(cell('example-manual', 'Plan')).toBe(cell('example-detected', 'Plan'));
    expect(cell('example-failed', 'Plan')).toBe(cell('example-free', 'Plan'));
    expect(html).not.toMatch(/pill[^"]*tone-/);
  });

  it('counts down to 00:00 UTC on Free and to the period end on Paid', () => {
    expect(cell('example-free', 'Resets in')).toBe('<td class="nowrap">9h 28m</td>');
    expect(cell('example-detected', 'Resets in')).toBe('<td class="nowrap">21d 9h</td>');
    expect(cell('example-manual', 'Resets in')).toBe('<td class="nowrap">30d 9h</td>');
  });

  it('shows the period meters of a paid account, and the Hyperdrive period total with no limit', () => {
    expect(cell('example-detected', 'Workers')).toContain('<progress class="meter tone-over" max="100" value="100" aria-label="Workers requests: 120% of the included amount">120%</progress>');
    expect(cell('example-detected', 'Hyperdrive')).toBe('<td data-sort="-1"><span class="meter-value">2.4M</span><span class="meter-note muted">no limit</span></td>');
  });

  it('shows the pill on the meta line of the account page, in the same style as the overview', () => {
    expect(head('acc-detected')).toMatchSnapshot();
    expect(head('acc-detected')).toContain('<span class="meta-item"><span class="pill">Paid</span></span>');
    expect(head('acc-manual')).toContain('<span class="meta-item"><span class="pill">Paid</span></span>');
    expect(head('acc-detected')).toContain('Resets in 21d 9h');
    expect(head('acc-failed')).toContain('<span class="meta-item"><span class="pill">Free</span></span>');
  });
});

describe('the Other column', () => {
  it('sits after the six metric columns, with an icon and a sort button', () => {
    const names = [...(/<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1] ?? '').matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(names).toEqual(['Account', 'Plan', 'Hyperdrive', 'Workers', 'KV reads', 'KV writes', 'KV deletes', 'KV lists', 'Other', 'Security', 'Resets in', 'Data until']);
    expect(html).toMatch(/<th scope="col" data-sort-type="number"><button class="sort-button" type="button"><svg[^>]*>[\s\S]*?<\/svg><span>Other<\/span>/);
  });

  it('renders the Other cell at 0%', () => {
    expect(cell('example-other-0', 'Other')).toMatchSnapshot();
    expect(cell('example-other-0', 'Other')).toContain('<span class="meter-name">D1 rows read</span>');
  });

  it('renders the Other cell at 75%', () => {
    expect(cell('example-other-75', 'Other')).toMatchSnapshot();
    expect(cell('example-other-75', 'Other')).toContain('<span class="meter-name">D1 storage</span><span class="meter-value">75%</span><progress class="meter tone-warn"');
  });

  it('renders the Other cell at 100%', () => {
    expect(cell('example-other-100', 'Other')).toMatchSnapshot();
    expect(cell('example-other-100', 'Other')).toContain('<span class="meter-name">Queues operations</span><span class="meter-value">100%</span><progress class="meter tone-over"');
  });

  it('takes Workers CPU time and the other products on a paid account, and shows "no data" with no sample', () => {
    expect(cell('example-detected', 'Other')).toContain('<span class="meter-name">D1 rows written</span><span class="meter-value">75%</span>');
    expect(cell('example-free', 'Other')).toBe('<td data-sort="-1"><span class="muted">no data</span></td>');
  });
});

describe('the Usage tab of a paid account', () => {
  const body = tabBody('acc-detected', 'usage');
  const subtitle = (label: string) => new RegExp(`<span>${label}</span></h2>[\\s\\S]*?<p class="panel-subtitle">([^<]*)</p>`).exec(body)?.[1];

  it('shows the period total against the included amount, with the estimated overage cost above $0', () => {
    expect(subtitle('Workers requests')).toBe('This period 12,000,000 / 10,000,000 included (120%) · estimated overage $0.60');
    expect(subtitle('KV reads')).toBe('This period 2,800,000 / 10,000,000 included (28%)');
    expect(subtitle('Workers CPU time')).toBe('This period 872,247 ms / 30,000,000 ms included (2%)');
    expect(subtitle('Hyperdrive queries')).toBe('This period 2,400,000 · no limit');
  });

  it('shows a storage gauge as a size, with no period', () => {
    expect(subtitle('D1 storage')).toBe('73.7 kB / 5.00 GB included (0%)');
    const free = tabBody('acc-o75', 'usage');
    expect(/<span>D1 storage<\/span><\/h2>[\s\S]*?<p class="panel-subtitle">([^<]*)<\/p>/.exec(free)?.[1]).toBe('3.75 GB / 5.00 GB (75%)');
  });

  it('keeps the day charts, with no limit line in the chart label of a period metric', () => {
    expect(body).toContain('aria-label="Workers requests today by hour UTC, with the last 7 days"');
    expect(tabBody('acc-free', 'usage')).toContain('aria-label="Workers requests today by hour UTC, with the last 7 days and the limit"');
  });

  it('gives each product its icon', () => {
    expect(body.match(/<h2 id="metric-\d+-title" class="panel-title"><svg/g)).toHaveLength(10);
  });
});

describe('the Settings tab', () => {
  it('is the fourth tab, a link with an icon and a name', () => {
    expect(ACCOUNT_TABS.map((t) => t.name)).toEqual(['Usage', 'Zones', 'Alerts', 'Settings']);
    expect(accountTab('settings')).toBe('settings');
    expect(head('acc-detected', 'settings')).toMatch(/<a class="tab" href="\?tab=settings" aria-current="page"><svg[^>]*>[\s\S]*?<\/svg><span>Settings<\/span><\/a>/);
    // No range picker on the Settings tab.
    expect(head('acc-detected', 'settings')).not.toContain('range-picker');
  });

  it('renders the Settings tab of a detected paid account (source auto)', () => {
    expect(tabBody('acc-detected', 'settings')).toMatchSnapshot();
  });

  it('renders the Settings tab of a manual paid account (source manual)', () => {
    expect(tabBody('acc-manual', 'settings')).toMatchSnapshot();
  });

  it('renders the Settings tab of an account with a detection error', () => {
    expect(tabBody('acc-failed', 'settings')).toMatchSnapshot();
  });

  it('renders the Settings tab after a change to auto, before the next check', () => {
    expect(tabBody('acc-pending', 'settings')).toMatchSnapshot();
  });

  it('marks the choice of the source and plan, with a checkmark, on disabled buttons that app.js turns on', () => {
    const pressed = (accountId: string) => [...tabBody(accountId, 'settings').matchAll(/data-plan-choice="(\w+)"[^>]*aria-pressed="true"/g)].map((m) => m[1]);
    expect(pressed('acc-detected')).toEqual(['auto']);
    expect(pressed('acc-manual')).toEqual(['paid']);
    expect(pressed('acc-failed')).toEqual(['auto']);
    const settings = tabBody('acc-detected', 'settings');
    expect(settings.match(/<button class="button plan-option" type="button" data-plan-choice="\w+" data-account-id="acc-detected" aria-pressed="(true|false)" disabled>/g)).toHaveLength(3);
    expect(settings.match(/icon-check/g)).toHaveLength(1);
  });

  it('shows the detected plan, the source, the period end, the error and the pending note', () => {
    const facts = (accountId: string) => [...tabBody(accountId, 'settings').matchAll(/<dt>([^<]*)<\/dt><dd>([\s\S]*?)<\/dd>/g)].map((m) => `${m[1]}: ${m[2]?.replace(/<[^>]+>/g, '')}`);
    expect(facts('acc-detected')).toEqual(['Cloudflare: Paid', 'Source: Auto, follows Cloudflare', 'Period ends: 2026-12-23 00:00 UTC']);
    expect(facts('acc-manual')).toEqual(['Cloudflare: Free', 'Source: Manual, set by hand', 'Period ends: none known']);
    expect(facts('acc-failed')).toEqual(['Cloudflare: not detected HTTP 403: Billing: Read is missing from the token', 'Source: Auto, follows Cloudflare', 'Period ends: none known']);
    expect(tabBody('acc-pending', 'settings')).toContain('Detects on the next check');
    expect(tabBody('acc-detected', 'settings')).not.toContain('Detects on the next check');
    expect(tabBody('acc-manual', 'settings')).not.toContain('Detects on the next check');
  });
});
