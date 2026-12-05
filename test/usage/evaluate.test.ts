// Phase 1 (#24): the alert math. From one reading and one limit: the percent, the projected total
// at 00:00 UTC, the levels reached, and the one message for the levels that are due. Plan 0008
// phase 3: the included amounts of a paid account, the projection to the period end, and the cost.
// Plan 0008 phase 4: the D1, Durable Objects and Queues metrics, and the storage gauges.
import { describe, expect, it } from 'vitest';
import {
  alertPeriod,
  evaluate,
  formatAmount,
  formatBytes,
  formatCost,
  formatDuration,
  formatTimeLeft,
  usageAlert,
  usageErrorAlert,
  usageErrorKey,
  usageKey,
  usageOkAlert,
  usageOkKey,
  type Level,
} from '../../src/modules/usage/core/evaluate.js';
import { limitsFor, type AccountLimit } from '../../src/modules/usage/core/limits.js';

const ACCOUNT = { accountId: '0123456789abcdef0123456789abcdef', label: 'Example' };
const DAY = '2026-12-01';
const NOW = new Date('2026-12-01T10:00:00Z');
const FREE = limitsFor({ plan: 'free', limits: null }, NOW).find((l) => l.metric.id === 'hyperdrive.queries') as AccountLimit;
const KEY = (level: Level, day = DAY) => usageKey(ACCOUNT.accountId, 'hyperdrive.queries', day, level);

/** Evaluates a Hyperdrive reading against the Free plan limit. */
function at(used: number, last60: number, dataUntil: string, limit: AccountLimit = FREE) {
  return evaluate({ metric: 'hyperdrive.queries', used, last60 }, limit, dataUntil);
}

describe('evaluate', () => {
  it('reaches no level under 70%', () => {
    const evaluation = at(69999, 0, '2026-12-01T12:00:00Z');
    expect(evaluation).toMatchObject({ limit: 100000, used: 69999, percent: 69, projected: 69999, minutesToReset: 720, reached: [] });
    expect(usageAlert(ACCOUNT, DAY, evaluation, [])).toBeUndefined();
  });

  it('reaches 70 at 70%', () => {
    expect(at(70000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70']);
  });

  it('reaches 70 and 90 at 90%', () => {
    expect(at(90000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70', '90']);
  });

  it('reaches every level at the limit and over it', () => {
    expect(at(100000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70', '90', '100', 'projection']);
    const over = at(150000, 0, '2026-12-01T12:00:00Z');
    expect(over.percent).toBe(150);
    expect(over.reached).toEqual(['70', '90', '100', 'projection']);
  });

  it('projects the total at 00:00 UTC from the rate of the last 60 minutes', () => {
    // 10h 32m to the reset at 10,000 an hour.
    const evaluation = at(31000, 10000, '2026-12-01T13:28:00Z');
    expect(evaluation.minutesToReset).toBe(632);
    expect(evaluation.projected).toBe(Math.round(31000 + (10000 / 60) * 632));
    expect(evaluation.reached).toEqual(['projection']);
  });

  it('reaches projection when the projected total is exactly the limit', () => {
    // 600 minutes to the reset at 100 a minute.
    expect(at(40000, 6000, '2026-12-01T14:00:00Z')).toMatchObject({ projected: 100000, reached: ['projection'] });
    expect(at(40000, 5999, '2026-12-01T14:00:00Z').reached).toEqual([]);
  });

  it('reaches no projection under 25% of the limit', () => {
    expect(at(24999, 30000, '2026-12-01T06:00:00Z')).toMatchObject({ reached: [] });
    expect(at(24999, 30000, '2026-12-01T06:00:00Z').projected).toBeGreaterThan(100000);
    expect(at(25000, 30000, '2026-12-01T06:00:00Z').reached).toEqual(['projection']);
  });

  it('uses the account override of a free account', () => {
    const [free] = limitsFor({ plan: 'free', limits: '{"hyperdrive.queries": 200000}' }, NOW);
    const evaluation = at(150000, 0, '2026-12-01T12:00:00Z', free);
    expect(evaluation).toMatchObject({ limit: 200000, percent: 75, reached: ['70'], kind: 'day', cost: null, projectedCost: null });
  });
});

describe('the 00:00 UTC boundary', () => {
  it('counts the minutes to the next 00:00 UTC from dataUntil', () => {
    expect(at(0, 0, '2026-12-01T23:59:00Z').minutesToReset).toBe(1);
    expect(at(0, 0, '2026-12-01T23:59:30.500Z').minutesToReset).toBe(0);
    expect(at(0, 0, '2026-12-02T00:00:00Z').minutesToReset).toBe(1440);
  });

  it('projects nothing more just before the reset', () => {
    expect(at(60000, 60000, '2026-12-01T23:59:30Z')).toMatchObject({ projected: 60000, reached: [] });
  });

  it('puts the day in the key, so a new day alerts again', () => {
    expect(usageKey(ACCOUNT.accountId, 'hyperdrive.queries', '2026-12-01', '90')).toBe('usage:0123456789abcdef0123456789abcdef:hyperdrive.queries:2026-12-01:90');
    const evaluation = at(70000, 0, '2026-12-02T08:00:00Z');
    const alert = usageAlert(ACCOUNT, '2026-12-02', evaluation, [KEY('70', '2026-12-01')]);
    expect(alert?.keys).toEqual([KEY('70', '2026-12-02')]);
    expect(usageAlert(ACCOUNT, '2026-12-02', evaluation, [KEY('70', '2026-12-02')])).toBeUndefined();
  });
});

describe('usageAlert', () => {
  it('sends 70 as info with the projection in the body', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(70000, 0, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70')],
      message: {
        title: 'Example: Hyperdrive queries at 70%',
        body: 'Hyperdrive queries 70% (70,000 / 100,000) on Example, projected 70,000 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'info',
        dedupeKey: KEY('70'),
      },
    });
  });

  it('sends one message with the highest level when several are due, and returns every due key', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(91204, 600, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70'), KEY('90')],
      message: {
        title: 'Example: Hyperdrive queries at 91%',
        body: 'Hyperdrive queries 91% (91,204 / 100,000) on Example, projected 97,524 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'warning',
        dedupeKey: KEY('90'),
      },
    });
  });

  it('skips held keys', () => {
    const evaluation = at(91204, 600, '2026-12-01T13:28:00Z');
    expect(usageAlert(ACCOUNT, DAY, evaluation, [KEY('70')])?.keys).toEqual([KEY('90')]);
    expect(usageAlert(ACCOUNT, DAY, evaluation, [KEY('70'), KEY('90')])).toBeUndefined();
  });

  it('sends 100 as critical with the block text', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(100512, 0, '2026-12-01T13:55:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70'), KEY('90'), KEY('100'), KEY('projection')],
      message: {
        title: 'Example: Hyperdrive queries at the limit',
        body: 'Hyperdrive queries 100% (100,512 / 100,000) on Example. Cloudflare blocks Hyperdrive queries on Example until 00:00 UTC, in 10h 5m. The count includes blocked queries.',
        severity: 'critical',
        dedupeKey: KEY('100'),
      },
    });
  });

  it('keeps the metric name as the table writes it, and names its unit in the block text', () => {
    const kvWrites = limitsFor({ plan: 'free', limits: null }, NOW).find((l) => l.metric.id === 'kv.writes');
    if (kvWrites === undefined) throw new Error('no kv.writes row');
    const evaluation = evaluate({ metric: 'kv.writes', used: 1000, last60: 0 }, kvWrites, '2026-12-01T13:55:00Z');
    expect(usageAlert(ACCOUNT, DAY, evaluation, [])?.message.body).toBe(
      'KV writes 100% (1,000 / 1,000) on Example. Cloudflare blocks KV writes on Example until 00:00 UTC, in 10h 5m. The count includes blocked writes.',
    );
  });

  it('sends the projection as a warning', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(31000, 10000, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('projection')],
      message: {
        title: 'Example: Hyperdrive queries projected over the limit',
        body: 'Hyperdrive queries 31% (31,000 / 100,000) on Example, projected 136,333 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'warning',
        dedupeKey: KEY('projection'),
      },
    });
  });

  it('ranks 70 above the projection', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(75000, 6000, '2026-12-01T13:28:00Z'), []);
    expect(alert?.keys).toEqual([KEY('70'), KEY('projection')]);
    expect(alert?.message).toMatchObject({ title: 'Example: Hyperdrive queries at 75%', severity: 'info', dedupeKey: KEY('70') });
  });

  it('sends a projection that becomes due after the 70 alert went out', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(75000, 6000, '2026-12-01T13:28:00Z'), [KEY('70')]);
    expect(alert?.keys).toEqual([KEY('projection')]);
    expect(alert?.message.title).toBe('Example: Hyperdrive queries projected over the limit');
  });
});

describe('the error alerts', () => {
  it('keys one error and one recovery per account', () => {
    expect(usageErrorKey(ACCOUNT.accountId)).toBe('usage.error:0123456789abcdef0123456789abcdef');
    expect(usageOkKey(ACCOUNT.accountId)).toBe('usage.ok:0123456789abcdef0123456789abcdef');
  });

  it('says that the reads fail, and that they work again', () => {
    expect(usageErrorAlert(ACCOUNT, 'GraphQL: not authorized')).toEqual({
      title: 'Example: usage reads fail',
      body: 'flarealoy could not read the usage of Example (0123456789abcdef0123456789abcdef): GraphQL: not authorized',
      severity: 'warning',
      dedupeKey: usageErrorKey(ACCOUNT.accountId),
    });
    expect(usageOkAlert(ACCOUNT)).toEqual({
      title: 'Example: usage reads work again',
      body: 'flarealoy reads the usage of Example (0123456789abcdef0123456789abcdef) again.',
      severity: 'info',
      dedupeKey: usageOkKey(ACCOUNT.accountId),
    });
  });
});

// The example paid account: billing period 2026-11-23 to 2026-12-23, read on 2026-12-05 at 10:00,
// 17d 14h (25,320 minutes) before the period end.
const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
const PAID_AT = '2026-12-05T10:00:00Z';
const paidLimit = (metric: string, limits: string | null = null, period: { periodStart: string; periodEnd: string } = PERIOD, now = new Date(PAID_AT)) => {
  const limit = limitsFor({ plan: 'paid', limits, ...period }, now).find((l) => l.metric.id === metric);
  if (limit === undefined) throw new Error(`no ${metric} limit`);
  return limit;
};
const REQUESTS = paidLimit('workers.requests');
/** Evaluates a Workers requests period total (and its last 60 minutes) against the included amount. */
const paidAt = (periodUsed: number, last60 = 0, limit = REQUESTS, dataUntil = PAID_AT) =>
  evaluate({ metric: limit.metric.id, used: 1000, last60, periodUsed }, limit, dataUntil);
const PERIOD_KEY = (level: Level, metric = 'workers.requests') => usageKey(ACCOUNT.accountId, metric as 'workers.requests', PERIOD.periodStart, level);
const PAID_BODY_END = 'The period ends on 2026-12-23 at 00:00 UTC, in 17d 14h.';

describe('evaluate on a paid account', () => {
  it('measures the period total against the included amount, to the period end', () => {
    expect(paidAt(6_999_999)).toMatchObject({ kind: 'period', limit: 10_000_000, used: 6_999_999, percent: 69, minutesToReset: 25_320, periodEnd: PERIOD.periodEnd, reached: [], cost: 0, projectedCost: 0 });
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, paidAt(6_999_999), [])).toBeUndefined();
  });

  it('reaches 70 at 70% of the included amount, as info', () => {
    const evaluation = paidAt(7_000_000);
    expect(evaluation.reached).toEqual(['70']);
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, [])).toEqual({
      keys: [PERIOD_KEY('70')],
      message: {
        title: 'Example: Workers requests at 70% of the included amount',
        body: `Workers requests 70% (7,000,000 / 10,000,000 included) on Example this billing period, projected 7,000,000 at the period end. The estimated overage cost is $0.00 now and $0.00 at the period end, at $0.30 per million above the included amount. ${PAID_BODY_END}`,
        severity: 'info',
        dedupeKey: PERIOD_KEY('70'),
      },
    });
  });

  it('reaches 90 at 90% of the included amount, as a warning', () => {
    const evaluation = paidAt(9_000_000);
    expect(evaluation.reached).toEqual(['70', '90']);
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, [])?.message).toMatchObject({ title: 'Example: Workers requests at 90% of the included amount', severity: 'warning', dedupeKey: PERIOD_KEY('90') });
  });

  it('reaches 100 at the included amount, as critical, with the cost and no block text', () => {
    const at100 = paidAt(10_000_000);
    expect(at100).toMatchObject({ reached: ['70', '90', '100', 'projection'], cost: 0 });
    const evaluation = paidAt(12_000_000);
    expect(evaluation.cost).toBeCloseTo(0.6, 10);
    const alert = usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, []);
    expect(alert?.message).toEqual({
      title: 'Example: Workers requests over the included amount',
      body: `Workers requests 120% (12,000,000 / 10,000,000 included) on Example this billing period, projected 12,000,000 at the period end. The estimated overage cost is $0.60 now and $0.60 at the period end, at $0.30 per million above the included amount. ${PAID_BODY_END}`,
      severity: 'critical',
      dedupeKey: PERIOD_KEY('100'),
    });
    expect(alert?.message.body).not.toContain('block');
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, at100, [])?.message.title).toBe('Example: Workers requests at the included amount');
  });

  it('projects to the period end from the rate of the last 60 minutes, and gives the projected cost', () => {
    // 25,320 minutes at 20,000 an hour: 5,000,000 + 8,440,000.
    const evaluation = paidAt(5_000_000, 20_000);
    expect(evaluation).toMatchObject({ projected: 13_440_000, reached: ['projection'], cost: 0 });
    expect(evaluation.projectedCost).toBeCloseTo(1.032, 10);
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, [])?.message).toEqual({
      title: 'Example: Workers requests projected over the included amount',
      body: `Workers requests 50% (5,000,000 / 10,000,000 included) on Example this billing period, projected 13,440,000 at the period end. The estimated overage cost is $0.00 now and $1.03 at the period end, at $0.30 per million above the included amount. ${PAID_BODY_END}`,
      severity: 'warning',
      dedupeKey: PERIOD_KEY('projection'),
    });
  });

  it('gives Hyperdrive no limit and no alert, and keeps its period total', () => {
    const hyperdrive = paidLimit('hyperdrive.queries');
    const evaluation = evaluate({ metric: 'hyperdrive.queries', used: 150_000, last60: 5_000, periodUsed: 2_500_000 }, hyperdrive, PAID_AT);
    expect(evaluation).toMatchObject({ limit: null, used: 2_500_000, percent: null, reached: [], cost: null, projectedCost: null });
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, [])).toBeUndefined();
  });

  it('measures a paid override as the limit, and the cost against the Cloudflare included amount', () => {
    const limit = paidLimit('workers.requests', '{"workers.requests": 2000000}');
    expect(paidAt(1_500_000, 0, limit)).toMatchObject({ limit: 2_000_000, percent: 75, reached: ['70'], cost: 0 });
    expect(paidAt(11_000_000, 0, limit).cost).toBeCloseTo(0.3, 10);
  });

  it('writes the CPU time in ms with its price', () => {
    const cpu = paidLimit('workers.cpu');
    const evaluation = evaluate({ metric: 'workers.cpu', used: 1000, last60: 0, periodUsed: 31_000_000 }, cpu, PAID_AT);
    expect(evaluation.cost).toBeCloseTo(0.02, 10);
    expect(usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, [])?.message.body).toBe(
      `Workers CPU time 103% (31,000,000 ms / 30,000,000 ms included) on Example this billing period, projected 31,000,000 ms at the period end. The estimated overage cost is $0.02 now and $0.02 at the period end, at $0.02 per million ms above the included amount. ${PAID_BODY_END}`,
    );
  });

  it('says when the total is partial, for a period longer than 32 days', () => {
    const limit = paidLimit('workers.requests', null, { periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' });
    const evaluation = paidAt(7_000_000, 0, limit);
    expect(evaluation).toMatchObject({ partial: true, readFrom: '2026-11-21T00:00:00Z' });
    expect(usageAlert(ACCOUNT, limit.periodStart, evaluation, [])?.message.body).toBe(
      `Workers requests 70% (7,000,000 / 10,000,000 included) on Example this billing period, projected 7,000,000 at the period end. The estimated overage cost is $0.00 now and $0.00 at the period end, at $0.30 per million above the included amount. ${PAID_BODY_END} The total counts from 2026-11-21 only, because one read covers at most 32 days.`,
    );
  });
});

describe('the period boundary', () => {
  it('counts the minutes to the period end, not to 00:00 UTC', () => {
    expect(paidAt(0, 0, REQUESTS, '2026-12-22T23:59:00Z').minutesToReset).toBe(1);
    expect(paidAt(0, 0, REQUESTS, '2026-12-22T00:00:00Z').minutesToReset).toBe(1440);
    expect(paidAt(0, 0, REQUESTS, '2026-12-21T00:00:00Z').minutesToReset).toBe(2880);
  });

  it('puts the period start in the key, so each level alerts once a period and again in the next period', () => {
    expect(alertPeriod(REQUESTS)).toBe('2026-11-23T00:00:00Z');
    expect(alertPeriod(FREE)).toBe('2026-12-01');
    expect(PERIOD_KEY('70')).toBe('usage:0123456789abcdef0123456789abcdef:workers.requests:2026-11-23T00:00:00Z:70');
    // A later day of the same period holds the key.
    const later = paidAt(7_500_000, 0, REQUESTS, '2026-12-20T10:00:00Z');
    expect(usageAlert(ACCOUNT, alertPeriod(REQUESTS), later, [PERIOD_KEY('70')])).toBeUndefined();
    // The next period has a new key.
    const next = paidLimit('workers.requests', null, { periodStart: '2026-12-23T00:00:00Z', periodEnd: '2027-01-23T00:00:00Z' }, new Date('2026-12-23T00:15:00Z'));
    const alert = usageAlert(ACCOUNT, alertPeriod(next), paidAt(7_000_000, 0, next, '2026-12-23T00:15:00Z'), [PERIOD_KEY('70')]);
    expect(alert?.keys).toEqual([usageKey(ACCOUNT.accountId, 'workers.requests', '2026-12-23T00:00:00Z', '70')]);
  });
});

describe('formatCost and formatTimeLeft', () => {
  it('gives dollars with cents, and under $0.01 for a small cost above 0', () => {
    expect(formatCost(0)).toBe('$0.00');
    expect(formatCost(1.032)).toBe('$1.03');
    expect(formatCost(1234.5)).toBe('$1,234.50');
    expect(formatCost(0.004)).toBe('under $0.01');
  });

  it('gives days and hours from one day on, else hours and minutes', () => {
    expect(formatTimeLeft(25_320)).toBe('17d 14h');
    expect(formatTimeLeft(1440)).toBe('1d 0h');
    expect(formatTimeLeft(632)).toBe('10h 32m');
  });
});

describe('formatDuration', () => {
  it('gives hours and minutes, or minutes only', () => {
    expect(formatDuration(632)).toBe('10h 32m');
    expect(formatDuration(605)).toBe('10h 5m');
    expect(formatDuration(60)).toBe('1h 0m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(0)).toBe('0m');
  });
});

/** One limit of a free account at NOW, or of the example paid account at PAID_AT. */
const freeLimit = (metric: string) => limitsFor({ plan: 'free', limits: null }, NOW).find((l) => l.metric.id === metric) as AccountLimit;
const GB = 1_000_000_000;

describe('the D1, Durable Objects and Queues totals', () => {
  it('measures each new total against its Free daily limit, with the block text at the limit', () => {
    const cases: [string, number, string][] = [
      ['d1.rows_read', 5_000_000, 'D1 rows read 100% (5,000,000 / 5,000,000) on Example. Cloudflare blocks D1 rows read on Example until 00:00 UTC, in 14h 0m. The count includes blocked rows.'],
      ['d1.rows_written', 100_000, 'D1 rows written 100% (100,000 / 100,000) on Example. Cloudflare blocks D1 rows written on Example until 00:00 UTC, in 14h 0m. The count includes blocked rows.'],
      ['do.requests', 100_000, 'Durable Objects requests 100% (100,000 / 100,000) on Example. Cloudflare blocks Durable Objects requests on Example until 00:00 UTC, in 14h 0m. The count includes blocked requests.'],
      ['do.duration', 13_000, 'Durable Objects duration 100% (13,000 GB-s / 13,000 GB-s) on Example. Cloudflare blocks Durable Objects duration on Example until 00:00 UTC, in 14h 0m.'],
      ['do.rows_read', 5_000_000, 'Durable Objects rows read 100% (5,000,000 / 5,000,000) on Example. Cloudflare blocks Durable Objects rows read on Example until 00:00 UTC, in 14h 0m. The count includes blocked rows.'],
      ['do.rows_written', 100_000, 'Durable Objects rows written 100% (100,000 / 100,000) on Example. Cloudflare blocks Durable Objects rows written on Example until 00:00 UTC, in 14h 0m. The count includes blocked rows.'],
      ['queues.operations', 10_000, 'Queues operations 100% (10,000 / 10,000) on Example. Cloudflare blocks Queues operations on Example until 00:00 UTC, in 14h 0m. The count includes blocked operations.'],
    ];
    for (const [metric, used, body] of cases) {
      const limit = freeLimit(metric);
      const evaluation = evaluate({ metric: limit.metric.id, used, last60: 0 }, limit, '2026-12-01T10:00:00Z');
      expect(evaluation, metric).toMatchObject({ kind: 'day', limit: used, percent: 100, reached: ['70', '90', '100', 'projection'] });
      expect(usageAlert(ACCOUNT, DAY, evaluation, [])?.message, metric).toMatchObject({ severity: 'critical', body });
    }
  });

  it('measures each new total against its included amount on a paid account, with its price', () => {
    const cases: [string, number, number, string][] = [
      ['d1.rows_read', 26_000_000_000, 1, '$0.001 per million'],
      ['d1.rows_written', 51_000_000, 1, '$1.00 per million'],
      ['do.requests', 2_000_000, 0.15, '$0.15 per million'],
      ['do.duration', 500_000, 1.25, '$12.50 per million GB-s'],
      ['do.rows_read', 26_000_000_000, 1, '$0.001 per million'],
      ['do.rows_written', 51_000_000, 1, '$1.00 per million'],
      ['queues.operations', 2_000_000, 0.4, '$0.40 per million'],
    ];
    for (const [metric, periodUsed, cost, price] of cases) {
      const evaluation = paidAt(periodUsed, 0, paidLimit(metric));
      expect(evaluation.kind, metric).toBe('period');
      expect(evaluation.cost, metric).toBeCloseTo(cost, 10);
      const alert = usageAlert(ACCOUNT, PERIOD.periodStart, evaluation, []);
      expect(alert?.message.severity, metric).toBe('critical');
      expect(alert?.message.body, metric).toContain(`at ${price} above the included amount`);
    }
  });

  it('projects the D1 rows from the rate of the last full hour', () => {
    // 5,000 rows written in the last full hour; 14 hours to the reset at 10:00.
    const limit = freeLimit('d1.rows_written');
    const evaluation = evaluate({ metric: 'd1.rows_written', used: 30_000, last60: 5_000 }, limit, '2026-12-01T10:00:00Z');
    expect(evaluation).toMatchObject({ projected: 100_000, minutesToReset: 840, reached: ['projection'] });
    expect(usageAlert(ACCOUNT, DAY, evaluation, [])?.message.title).toBe('Example: D1 rows written projected over the limit');
  });
});

describe('the storage gauges', () => {
  const FREE_D1 = freeLimit('d1.storage');
  const gaugeAt = (used: number, limit: AccountLimit = FREE_D1, last60 = 0) => evaluate({ metric: limit.metric.id, used, last60, periodUsed: used }, limit, '2026-12-01T10:00:00Z');

  it('measures the newest size against 5 GB, with no projection', () => {
    expect(gaugeAt(3_499_999_999, FREE_D1, 1_000_000)).toMatchObject({ limit: 5 * GB, percent: 69, projected: 3_499_999_999, reached: [] });
    expect(gaugeAt(3.5 * GB).reached).toEqual(['70']);
    expect(gaugeAt(4.5 * GB).reached).toEqual(['70', '90']);
    expect(gaugeAt(5 * GB).reached).toEqual(['70', '90', '100']);
    expect(gaugeAt(6 * GB)).toMatchObject({ percent: 120, reached: ['70', '90', '100'] });
  });

  it('alerts a free gauge at 70% (info), 90% (warning) and 100% (critical), with no reset at 00:00 UTC', () => {
    const key = (level: Level) => usageKey(ACCOUNT.accountId, 'd1.storage', DAY, level);
    expect(usageAlert(ACCOUNT, DAY, gaugeAt(3.5 * GB), [])?.message).toEqual({
      title: 'Example: D1 storage at 70%',
      body: 'D1 storage 70% (3.50 GB / 5.00 GB) on Example. The Free plan limit is a total, so it does not reset at 00:00 UTC.',
      severity: 'info',
      dedupeKey: key('70'),
    });
    expect(usageAlert(ACCOUNT, DAY, gaugeAt(4.5 * GB), [key('70')])?.message).toMatchObject({ title: 'Example: D1 storage at 90%', severity: 'warning', dedupeKey: key('90') });
    const full = usageAlert(ACCOUNT, DAY, gaugeAt(5 * GB), [key('70'), key('90')]);
    expect(full?.message).toEqual({
      title: 'Example: D1 storage at the limit',
      body: 'D1 storage 100% (5.00 GB / 5.00 GB) on Example. The Free plan limit is a total, so it does not reset at 00:00 UTC.',
      severity: 'critical',
      dedupeKey: key('100'),
    });
    expect(full?.keys).toEqual([key('100')]);
  });

  it('alerts a paid gauge against the included 5 GB, with the estimated GB-month cost', () => {
    const d1 = paidLimit('d1.storage');
    const key = (level: Level) => usageKey(ACCOUNT.accountId, 'd1.storage', '2026-12-01', level);
    expect(gaugeAt(4.5 * GB, d1)).toMatchObject({ kind: 'period', percent: 90, reached: ['70', '90'], cost: 0, projectedCost: 0 });
    expect(usageAlert(ACCOUNT, '2026-12-01', gaugeAt(3.5 * GB, d1), [])?.message).toEqual({
      title: 'Example: D1 storage at 70% of the included amount',
      body: 'D1 storage 70% (3.50 GB / 5.00 GB included) on Example. At this size, the estimated storage cost is $0.00 a month, at $0.75 per GB-month above the included amount. This is an estimate: Cloudflare bills the average size over the month.',
      severity: 'info',
      dedupeKey: key('70'),
    });
    const over = gaugeAt(7 * GB, d1);
    expect(over.cost).toBeCloseTo(1.5, 10);
    expect(usageAlert(ACCOUNT, '2026-12-01', over, [])?.message).toMatchObject({
      title: 'Example: D1 storage over the included amount',
      body: 'D1 storage 140% (7.00 GB / 5.00 GB included) on Example. At this size, the estimated storage cost is $1.50 a month, at $0.75 per GB-month above the included amount. This is an estimate: Cloudflare bills the average size over the month.',
      severity: 'critical',
    });
    const durable = gaugeAt(6 * GB, paidLimit('do.storage'));
    expect(durable.cost).toBeCloseTo(0.2, 10);
    expect(usageAlert(ACCOUNT, '2026-12-01', durable, [])?.message.body).toContain('$0.20 a month, at $0.20 per GB-month');
  });

  it('keys a gauge by the UTC day on both plans, so each level alerts once a day while the size stays above it', () => {
    const at = new Date('2026-12-05T10:00:00Z');
    expect(alertPeriod(paidLimit('d1.storage'), at)).toBe('2026-12-05');
    expect(alertPeriod(paidLimit('do.storage'), new Date('2026-12-06T00:05:00Z'))).toBe('2026-12-06');
    expect(alertPeriod(freeLimit('d1.storage'), at)).toBe('2026-12-05');
    // The totals keep their period.
    expect(alertPeriod(REQUESTS, at)).toBe(PERIOD.periodStart);
  });
});

describe('formatBytes and formatAmount', () => {
  it('writes bytes in kB, MB or GB (10^3 steps)', () => {
    expect(formatBytes(0)).toBe('0 bytes');
    expect(formatBytes(999)).toBe('999 bytes');
    expect(formatBytes(73_728)).toBe('73.7 kB');
    expect(formatBytes(12_500_000)).toBe('12.5 MB');
    expect(formatBytes(5 * GB)).toBe('5.00 GB');
  });

  it('writes a number with the unit of its metric', () => {
    expect(formatAmount(freeLimit('do.duration').metric, 13_000)).toBe('13,000 GB-s');
    expect(formatAmount(freeLimit('d1.storage').metric, 73_728)).toBe('73.7 kB');
    expect(formatAmount(freeLimit('queues.operations').metric, 10_000)).toBe('10,000');
  });
});
