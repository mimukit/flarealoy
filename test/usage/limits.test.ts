// Phase 1 and 5 (#24): the usage limits table, the account limit overrides, and `--limit` specs.
// Plan 0008 phase 3: the paid included amounts and prices, workers.cpu, and the period limits.
// Plan 0008 phase 4: the D1, Durable Objects and Queues rows, the time fields and the gauges.
import { describe, expect, it } from 'vitest';
import { AccountError } from '../../src/core/accounts.js';
import { applyLimitSpecs, limitsFor, METRIC_IDS, METRICS, parseOverrides } from '../../src/modules/usage/core/limits.js';

const HYPERDRIVE = METRICS.find((m) => m.id === 'hyperdrive.queries');
const NOW = new Date('2026-12-05T10:00:00.000Z');
/** The free day of NOW. */
const FREE_DAY = { kind: 'day', periodStart: '2026-12-05T00:00:00Z', periodEnd: '2026-12-06T00:00:00Z', readFrom: '2026-12-05T00:00:00Z', partial: false };
/** The billing period of the example paid account. */
const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
const PAID_PERIOD = { kind: 'period', ...PERIOD, readFrom: PERIOD.periodStart, partial: false };
const WORKERS_PRICING = 'https://developers.cloudflare.com/workers/platform/pricing/';
const KV_PRICING = 'https://developers.cloudflare.com/kv/platform/pricing/';

describe('the limits table', () => {
  it('has the Hyperdrive row with its source page and check date', () => {
    expect(HYPERDRIVE).toEqual({
      id: 'hyperdrive.queries',
      label: 'Hyperdrive queries',
      dataset: 'hyperdriveQueriesAdaptiveGroups',
      field: 'count',
      timeField: 'datetime',
      granularity: 'minute',
      kind: 'total',
      freeLimit: 100000,
      paid: null,
      source: 'https://developers.cloudflare.com/hyperdrive/platform/limits/',
      checked: '2026-12-01',
    });
    expect(METRIC_IDS).toEqual(METRICS.map((m) => m.id));
    expect(METRIC_IDS).toContain('hyperdrive.queries');
  });

  it('has the Workers and KV rows with their source pages and check date', () => {
    const kv = (action: 'read' | 'write' | 'delete' | 'list', label: string, freeLimit: number, source: string, included: number, pricePerMillion: number) => ({
      id: `kv.${action}s`,
      label,
      dataset: 'kvOperationsAdaptiveGroups',
      field: 'sum.requests',
      timeField: 'datetime',
      granularity: 'minute',
      kind: 'total',
      actionType: action,
      freeLimit,
      paid: { included, pricePerMillion, source: KV_PRICING, checked: '2026-12-05' },
      source,
      checked: '2026-12-01',
    });
    expect(METRICS.slice(1, 6)).toEqual([
      {
        id: 'workers.requests',
        label: 'Workers requests',
        dataset: 'workersInvocationsAdaptive',
        field: 'sum.requests',
        timeField: 'datetime',
        granularity: 'minute',
        kind: 'total',
        freeLimit: 100000,
        paid: { included: 10_000_000, pricePerMillion: 0.3, source: WORKERS_PRICING, checked: '2026-12-05' },
        source: 'https://developers.cloudflare.com/workers/platform/limits/',
        checked: '2026-12-01',
      },
      kv('read', 'KV reads', 100000, 'https://developers.cloudflare.com/kv/platform/limits/', 10_000_000, 0.5),
      kv('write', 'KV writes', 1000, 'https://developers.cloudflare.com/kv/platform/limits/', 1_000_000, 5),
      kv('delete', 'KV deletes', 1000, KV_PRICING, 1_000_000, 5),
      kv('list', 'KV lists', 1000, KV_PRICING, 1_000_000, 5),
    ]);
  });

  it('has the paid-only Workers CPU time row in ms, from sum.cpuTimeUs', () => {
    expect(METRICS[6]).toEqual({
      id: 'workers.cpu',
      label: 'Workers CPU time',
      dataset: 'workersInvocationsAdaptive',
      field: 'sum.cpuTimeUs',
      timeField: 'datetime',
      granularity: 'minute',
      kind: 'total',
      divisor: 1000,
      unit: 'ms',
      freeLimit: null,
      paid: { included: 30_000_000, pricePerMillion: 0.02, source: WORKERS_PRICING, checked: '2026-12-05' },
      source: WORKERS_PRICING,
      checked: '2026-12-05',
    });
    expect(METRIC_IDS.slice(0, 7)).toEqual(['hyperdrive.queries', 'workers.requests', 'kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists', 'workers.cpu']);
  });

  it('has the D1, Durable Objects and Queues rows with their datasets, time fields, limits and prices', () => {
    const D1 = 'https://developers.cloudflare.com/d1/platform/pricing/';
    const DO = 'https://developers.cloudflare.com/durable-objects/platform/pricing/';
    const QUEUES = 'https://developers.cloudflare.com/queues/platform/pricing/';
    const GB = 1_000_000_000;
    const row = (id: string, label: string, dataset: string, field: string, timeField: string, granularity: string | null, freeLimit: number, included: number, price: number, source: string, extra: object = {}) => ({
      id,
      label,
      dataset,
      field,
      timeField,
      granularity,
      kind: 'total',
      freeLimit,
      paid: { included, pricePerMillion: price, source, checked: '2026-12-05' },
      source,
      checked: '2026-12-05',
      ...extra,
    });
    const gauge = (id: string, label: string, dataset: string, field: string, pricePerGbMonth: number, source: string, extra: object = {}) => ({
      id,
      label,
      dataset,
      field,
      timeField: 'datetime',
      granularity: null,
      kind: 'gauge',
      unit: 'bytes',
      freeLimit: 5 * GB,
      paid: { included: 5 * GB, pricePerGbMonth, source, checked: '2026-12-05' },
      source,
      checked: '2026-12-05',
      ...extra,
    });
    expect(METRICS.slice(7)).toEqual([
      row('d1.rows_read', 'D1 rows read', 'd1AnalyticsAdaptiveGroups', 'sum.rowsRead', 'datetimeHour', 'hour', 5_000_000, 25_000_000_000, 0.001, D1),
      row('d1.rows_written', 'D1 rows written', 'd1AnalyticsAdaptiveGroups', 'sum.rowsWritten', 'datetimeHour', 'hour', 100_000, 50_000_000, 1, D1),
      gauge('d1.storage', 'D1 storage', 'd1StorageAdaptiveGroups', 'max.databaseSizeBytes', 0.75, D1, { gaugeKey: 'databaseId' }),
      row('do.requests', 'Durable Objects requests', 'durableObjectsInvocationsAdaptiveGroups', 'sum.requests', 'datetime', 'minute', 100_000, 1_000_000, 0.15, DO),
      row('do.duration', 'Durable Objects duration', 'durableObjectsPeriodicGroups', 'sum.duration', 'datetimeMinute', 'minute', 13_000, 400_000, 12.5, DO, { unit: 'GB-s' }),
      row('do.rows_read', 'Durable Objects rows read', 'durableObjectsPeriodicGroups', 'sum.rowsRead', 'datetimeMinute', 'minute', 5_000_000, 25_000_000_000, 0.001, DO),
      row('do.rows_written', 'Durable Objects rows written', 'durableObjectsPeriodicGroups', 'sum.rowsWritten', 'datetimeMinute', 'minute', 100_000, 50_000_000, 1, DO),
      gauge('do.storage', 'Durable Objects storage', 'durableObjectsStorageGroups', 'max.storedBytes', 0.2, DO),
      row('queues.operations', 'Queues operations', 'queueMessageOperationsAdaptiveGroups', 'sum.billableOperations', 'datetime', 'minute', 10_000, 1_000_000, 0.4, QUEUES),
    ]);
  });

  it('reads every older row on datetime with minute rate rows, as a total', () => {
    for (const metric of METRICS.slice(0, 7)) expect(metric, metric.id).toMatchObject({ timeField: 'datetime', granularity: 'minute', kind: 'total' });
  });
});

describe('limitsFor', () => {
  it('gives a free account every metric with a Free limit, for the UTC day', () => {
    const limits = limitsFor({ plan: 'free', limits: null }, NOW);
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 100000, overridden: false, ...FREE_DAY });
    expect(limits.map((l) => [l.metric.id, l.limit, l.overridden, l.kind])).toEqual([
      ['hyperdrive.queries', 100000, false, 'day'],
      ['workers.requests', 100000, false, 'day'],
      ['kv.reads', 100000, false, 'day'],
      ['kv.writes', 1000, false, 'day'],
      ['kv.deletes', 1000, false, 'day'],
      ['kv.lists', 1000, false, 'day'],
      ['d1.rows_read', 5_000_000, false, 'day'],
      ['d1.rows_written', 100_000, false, 'day'],
      ['d1.storage', 5_000_000_000, false, 'day'],
      ['do.requests', 100_000, false, 'day'],
      ['do.duration', 13_000, false, 'day'],
      ['do.rows_read', 5_000_000, false, 'day'],
      ['do.rows_written', 100_000, false, 'day'],
      ['do.storage', 5_000_000_000, false, 'day'],
      ['queues.operations', 10_000, false, 'day'],
    ]);
  });

  it('starts the free day at 00:00 UTC, also exactly at the boundary', () => {
    const [first] = limitsFor({ plan: 'free', limits: null }, new Date('2026-12-06T00:00:00.000Z'));
    expect(first).toMatchObject({ periodStart: '2026-12-06T00:00:00Z', periodEnd: '2026-12-07T00:00:00Z' });
    const [last] = limitsFor({ plan: 'free', limits: null }, new Date('2026-12-05T23:59:59.999Z'));
    expect(last).toMatchObject({ periodStart: '2026-12-05T00:00:00Z', periodEnd: '2026-12-06T00:00:00Z' });
  });

  it('applies an override to a free account, also on workers.cpu, which has no Free limit', () => {
    const limits = limitsFor({ plan: 'free', limits: '{"hyperdrive.queries": 200000, "workers.cpu": 500000}' }, NOW);
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 200000, overridden: true, ...FREE_DAY });
    expect(limits.find((l) => l.metric.id === 'workers.cpu')).toMatchObject({ limit: 500000, overridden: true, kind: 'day' });
  });

  it('gives a paid account every metric at its included amount for the billing period, and Hyperdrive with no limit', () => {
    const limits = limitsFor({ plan: 'paid', limits: null, ...PERIOD }, NOW);
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: null, overridden: false, ...PAID_PERIOD });
    expect(limits.map((l) => [l.metric.id, l.limit, l.kind, l.periodStart, l.periodEnd])).toEqual(
      [
        ['hyperdrive.queries', null],
        ['workers.requests', 10_000_000],
        ['kv.reads', 10_000_000],
        ['kv.writes', 1_000_000],
        ['kv.deletes', 1_000_000],
        ['kv.lists', 1_000_000],
        ['workers.cpu', 30_000_000],
        ['d1.rows_read', 25_000_000_000],
        ['d1.rows_written', 50_000_000],
        ['d1.storage', 5_000_000_000],
        ['do.requests', 1_000_000],
        ['do.duration', 400_000],
        ['do.rows_read', 25_000_000_000],
        ['do.rows_written', 50_000_000],
        ['do.storage', 5_000_000_000],
        ['queues.operations', 1_000_000],
      ].map(([id, limit]) => [id, limit, 'period', PERIOD.periodStart, PERIOD.periodEnd]),
    );
  });

  it('uses the calendar month (UTC) for a paid account without a known period', () => {
    const [first] = limitsFor({ plan: 'paid', limits: null }, NOW);
    expect(first).toMatchObject({ kind: 'period', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z', readFrom: '2026-12-01T00:00:00Z', partial: false });
    const [december] = limitsFor({ plan: 'paid', limits: null, periodStart: null, periodEnd: null }, new Date('2026-12-31T23:59:59.000Z'));
    expect(december).toMatchObject({ periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z' });
  });

  it('uses the calendar month when the stored period does not hold now: at the period end, or later', () => {
    expect(limitsFor({ plan: 'paid', limits: null, ...PERIOD }, new Date('2026-12-22T23:59:59.999Z'))[0]).toMatchObject(PERIOD);
    expect(limitsFor({ plan: 'paid', limits: null, ...PERIOD }, new Date('2026-12-23T00:00:00.000Z'))[0]).toMatchObject({ periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z' });
    expect(limitsFor({ plan: 'paid', limits: null, ...PERIOD }, new Date('2026-11-22T12:00:00.000Z'))[0]).toMatchObject({ periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-01T00:00:00Z' });
  });

  it('reads a period longer than 32 days from its end - 32 days, and marks the total partial', () => {
    const long = { periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
    expect(limitsFor({ plan: 'paid', limits: null, ...long }, NOW)[0]).toMatchObject({ ...long, readFrom: '2026-11-21T00:00:00Z', partial: true });
    // 32 days exactly is one read.
    const exact = { periodStart: '2026-11-21T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
    expect(limitsFor({ plan: 'paid', limits: null, ...exact }, NOW)[0]).toMatchObject({ ...exact, readFrom: exact.periodStart, partial: false });
  });

  it('writes the period times at seconds precision', () => {
    const [first] = limitsFor({ plan: 'paid', limits: null, periodStart: '2026-11-23T00:00:00.000Z', periodEnd: '2026-12-23T00:00:00.000Z' }, NOW);
    expect(first).toMatchObject(PERIOD);
  });

  it('replaces the included amount of a paid account with its override, Hyperdrive too', () => {
    const limits = limitsFor({ plan: 'paid', limits: '{"workers.requests": 2000000, "hyperdrive.queries": 500000}', ...PERIOD }, NOW);
    expect(limits.find((l) => l.metric.id === 'workers.requests')).toMatchObject({ limit: 2_000_000, overridden: true, kind: 'period' });
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 500000, overridden: true, ...PAID_PERIOD });
    expect(limits.find((l) => l.metric.id === 'kv.reads')).toMatchObject({ limit: 10_000_000, overridden: false });
  });

  it('ignores unknown override keys and bad values', () => {
    const paid = limitsFor({ plan: 'paid', limits: '{"nope": 5, "hyperdrive.queries": -3}', ...PERIOD }, NOW);
    expect(paid.find((l) => l.metric.id === 'hyperdrive.queries')).toMatchObject({ limit: null, overridden: false });
    const free = limitsFor({ plan: 'free', limits: '{"nope": 5, "hyperdrive.queries": 1.5}' }, NOW);
    expect(free.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 100000, overridden: false, ...FREE_DAY });
  });
});

describe('parseOverrides', () => {
  it('keeps metric ids with positive safe integers only', () => {
    expect(parseOverrides(null)).toEqual({});
    expect(parseOverrides('not json')).toEqual({});
    expect(parseOverrides('[1, 2]')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 200000}')).toEqual({ 'hyperdrive.queries': 200000 });
    expect(parseOverrides('{"hyperdrive.queries": "200000"}')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 0}')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 9007199254740993}')).toEqual({});
    expect(parseOverrides('{"other": 1, "hyperdrive.queries": 7}')).toEqual({ 'hyperdrive.queries': 7 });
  });
});

describe('applyLimitSpecs', () => {
  it('sets a limit', () => {
    expect(applyLimitSpecs(null, ['hyperdrive.queries=200000'])).toBe('{"hyperdrive.queries":200000}');
  });

  it('removes a limit with default, and gives null when none is left', () => {
    expect(applyLimitSpecs('{"hyperdrive.queries":200000}', ['hyperdrive.queries=default'])).toBeNull();
    expect(applyLimitSpecs(null, ['hyperdrive.queries=default'])).toBeNull();
  });

  it('applies the specs in order', () => {
    expect(applyLimitSpecs(null, ['hyperdrive.queries=5', 'hyperdrive.queries=6'])).toBe('{"hyperdrive.queries":6}');
  });

  it('accepts the Workers and KV ids, and writes them in table order', () => {
    expect(applyLimitSpecs(null, ['kv.lists=5000', 'workers.requests=200000', 'kv.reads=1', 'kv.writes=2', 'kv.deletes=3'])).toBe(
      '{"workers.requests":200000,"kv.reads":1,"kv.writes":2,"kv.deletes":3,"kv.lists":5000}',
    );
    expect(applyLimitSpecs('{"kv.writes":2,"hyperdrive.queries":7}', ['kv.writes=default'])).toBe('{"hyperdrive.queries":7}');
  });

  it('stops on an unknown metric id', () => {
    expect(() => applyLimitSpecs(null, ['nope=1'])).toThrow(AccountError);
    expect(() => applyLimitSpecs(null, ['nope=1'])).toThrow(
      'unknown metric: nope; the metrics are hyperdrive.queries, workers.requests, kv.reads, kv.writes, kv.deletes, kv.lists, workers.cpu, d1.rows_read, d1.rows_written, d1.storage, do.requests, do.duration, do.rows_read, do.rows_written, do.storage, queues.operations',
    );
  });

  it('stops on a value that is not a positive integer or default', () => {
    for (const spec of ['hyperdrive.queries=0', 'hyperdrive.queries=-1', 'hyperdrive.queries=1.5', 'hyperdrive.queries=abc', 'hyperdrive.queries=', 'hyperdrive.queries', 'hyperdrive.queries=99999999999999999999']) {
      expect(() => applyLimitSpecs(null, [spec]), spec).toThrow(AccountError);
    }
  });
});
