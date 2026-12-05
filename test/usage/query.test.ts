// Phase 1 and 5 (#24): the GraphQL query for one account and one UTC day, and the parser of its
// response. Plan 0008 phase 3: workers.cpu and the period total of a paid account. Plan 0008
// phase 4: the D1, Durable Objects and Queues datasets, the storage gauges, and one request for
// each product.
// The responses are JSON fixtures with an example account ID.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../../src/modules/usage/core/api.js';
import { METRICS, type MetricId, type MetricRow } from '../../src/modules/usage/core/limits.js';
import { GRAPHQL_URL, mergeReadings, parseUsage, productGroups, usageQuery } from '../../src/modules/usage/core/query.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const UNTIL = new Date('2026-12-01T10:57:31.456Z');
const REQUEST = { accountId: ACCOUNT, metrics: METRICS.filter((m) => m.id === 'hyperdrive.queries'), day: '2026-12-01', until: UNTIL };

const metric = (id: MetricId): MetricRow => {
  const row = METRICS.find((m) => m.id === id);
  if (row === undefined) throw new Error(`no metric ${id}`);
  return row;
};
const KV_READS = metric('kv.reads');
/** A read of the six Hyperdrive, Workers and KV metrics with a Free limit (the older fixtures hold these). */
const ALL = { ...REQUEST, metrics: METRICS.slice(0, 6) };
/** A read of the seven Hyperdrive, Workers and KV metrics with the period total, as for a paid account. */
const PAID = { accountId: ACCOUNT, metrics: METRICS.slice(0, 7), day: '2026-12-05', until: new Date('2026-12-05T10:57:31Z'), period: '2026-11-23T00:00:00Z' };

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

describe('usageQuery', () => {
  it('targets the Cloudflare GraphQL endpoint', () => {
    expect(GRAPHQL_URL).toBe('https://api.cloudflare.com/client/v4/graphql');
  });

  it('gives the variables of the day, the read time and the 2 hours before it', () => {
    expect(usageQuery(REQUEST).variables).toEqual({
      account: ACCOUNT,
      start: '2026-12-01T00:00:00Z',
      until: '2026-12-01T10:57:31Z',
      recent: '2026-12-01T08:57:31Z',
    });
  });

  it('reads a day total and the minute rows of each metric', () => {
    const { query } = usageQuery(REQUEST);
    expect(query).toContain('query($account: String!, $start: Time!, $until: Time!, $recent: Time!)');
    expect(query).toContain('accounts(filter: { accountTag: $account })');
    expect(query).toContain(
      'hyperdrive_queries_day: hyperdriveQueriesAdaptiveGroups(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until }) { count }',
    );
    expect(query).toContain(
      'hyperdrive_queries_min: hyperdriveQueriesAdaptiveGroups(limit: 200, filter: { datetime_geq: $recent, datetime_lt: $until }, orderBy: [datetimeMinute_DESC]) { count dimensions { datetimeMinute } }',
    );
  });

  it('filters a KV metric on its action type and reads sum.requests', () => {
    const { query } = usageQuery({ ...REQUEST, metrics: [KV_READS] });
    expect(query).toContain(
      'kv_reads_day: kvOperationsAdaptiveGroups(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until, actionType: "read" }) { sum { requests } }',
    );
    expect(query).toContain(
      'kv_reads_min: kvOperationsAdaptiveGroups(limit: 200, filter: { datetime_geq: $recent, datetime_lt: $until, actionType: "read" }, orderBy: [datetimeMinute_DESC]) { sum { requests } dimensions { datetimeMinute } }',
    );
    expect(query).not.toContain('hyperdrive');
  });

  it('reads all six metrics of an account in one query', () => {
    const { query } = usageQuery(ALL);
    expect(query.match(/accounts\(filter: /g)).toHaveLength(1);
    expect(query.match(/^ {6}\w+_(day|min): /gm)).toHaveLength(12);
    expect(query).toContain(
      'workers_requests_day: workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until }) { sum { requests } }',
    );
    expect(query).toContain(
      'workers_requests_min: workersInvocationsAdaptive(limit: 200, filter: { datetime_geq: $recent, datetime_lt: $until }, orderBy: [datetimeMinute_DESC]) { sum { requests } dimensions { datetimeMinute } }',
    );
    for (const [stem, action] of [['kv_reads', 'read'], ['kv_writes', 'write'], ['kv_deletes', 'delete'], ['kv_lists', 'list']]) {
      expect(query).toContain(`${stem}_day: kvOperationsAdaptiveGroups(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until, actionType: "${action}" }) { sum { requests } }`);
      expect(query).toContain(
        `${stem}_min: kvOperationsAdaptiveGroups(limit: 200, filter: { datetime_geq: $recent, datetime_lt: $until, actionType: "${action}" }, orderBy: [datetimeMinute_DESC]) { sum { requests } dimensions { datetimeMinute } }`,
      );
    }
  });
});

describe('the period read of a paid account', () => {
  it('adds the $period variable and a period total of each metric', () => {
    const { query, variables } = usageQuery(PAID);
    expect(variables).toEqual({ account: ACCOUNT, start: '2026-12-05T00:00:00Z', until: '2026-12-05T10:57:31Z', recent: '2026-12-05T08:57:31Z', period: '2026-11-23T00:00:00Z' });
    expect(query).toContain('query($account: String!, $start: Time!, $until: Time!, $recent: Time!, $period: Time!)');
    expect(query.match(/^ {6}\w+_(day|min|period): /gm)).toHaveLength(21);
    expect(query).toContain(
      'workers_requests_period: workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $period, datetime_lt: $until }) { sum { requests } }',
    );
    expect(query).toContain(
      'kv_writes_period: kvOperationsAdaptiveGroups(limit: 1, filter: { datetime_geq: $period, datetime_lt: $until, actionType: "write" }) { sum { requests } }',
    );
    expect(query).toContain('hyperdrive_queries_period: hyperdriveQueriesAdaptiveGroups(limit: 1, filter: { datetime_geq: $period, datetime_lt: $until }) { count }');
  });

  it('reads workers.cpu from sum.cpuTimeUs', () => {
    const { query } = usageQuery(PAID);
    expect(query).toContain('workers_cpu_day: workersInvocationsAdaptive(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until }) { sum { cpuTimeUs } }');
    expect(query).toContain(
      'workers_cpu_min: workersInvocationsAdaptive(limit: 200, filter: { datetime_geq: $recent, datetime_lt: $until }, orderBy: [datetimeMinute_DESC]) { sum { cpuTimeUs } dimensions { datetimeMinute } }',
    );
  });

  it('reads no period total without a period', () => {
    const { query, variables } = usageQuery(ALL);
    expect(query).not.toContain('$period');
    expect(variables).not.toHaveProperty('period');
  });

  it('gives the period total of each metric, and the CPU time in ms', () => {
    expect(parseUsage(fixture('paid-period.json'), PAID)).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-05',
      dataUntil: '2026-12-05T10:55:00Z',
      metrics: [
        { metric: 'hyperdrive.queries', used: 150000, last60: 120, periodUsed: 2500000 },
        { metric: 'workers.requests', used: 62000, last60: 500, periodUsed: 7000000 },
        { metric: 'kv.reads', used: 45000, last60: 0, periodUsed: 900000 },
        { metric: 'kv.writes', used: 0, last60: 0, periodUsed: 0 },
        { metric: 'kv.deletes', used: 0, last60: 0, periodUsed: 0 },
        { metric: 'kv.lists', used: 0, last60: 0, periodUsed: 0 },
        // 1,234,567 µs, 100,400 µs in the last 60 minutes, 872,247,803 µs in the period.
        { metric: 'workers.cpu', used: 1235, last60: 100, periodUsed: 872248 },
      ],
    });
  });

  it('turns a response without the period total of a requested metric into a UsageError', () => {
    expect(() => parseUsage(fixture('all-metrics.json'), { ...ALL, period: '2026-11-23T00:00:00Z' })).toThrow('unexpected GraphQL response: hyperdrive_queries_period is missing');
  });
});

describe('parseUsage', () => {
  it('gives the day total, the count of the last 60 minutes and the newest minute', () => {
    expect(parseUsage(fixture('normal.json'), REQUEST)).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-01',
      dataUntil: '2026-12-01T10:54:00Z',
      metrics: [{ metric: 'hyperdrive.queries', used: 91204, last60: 300 }],
    });
  });

  it('gives 0 for an empty day, and the read time as dataUntil', () => {
    expect(parseUsage(fixture('empty-day.json'), REQUEST)).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-01',
      dataUntil: '2026-12-01T10:57:31.456Z',
      metrics: [{ metric: 'hyperdrive.queries', used: 0, last60: 0 }],
    });
  });

  it('counts the last 60 minutes back from the newest minute of every metric', () => {
    const reading = parseUsage(fixture('kv-and-hyperdrive.json'), { ...REQUEST, metrics: [...REQUEST.metrics, KV_READS] });
    expect(reading.dataUntil).toBe('2026-12-01T10:50:00Z');
    expect(reading.metrics).toEqual([
      { metric: 'hyperdrive.queries', used: 5000, last60: 10 },
      { metric: 'kv.reads', used: 4321, last60: 40 },
    ]);
  });

  it('reads all six metrics, with KV split by its actionType aliases and Workers from sum.requests', () => {
    expect(parseUsage(fixture('all-metrics.json'), ALL)).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-01',
      dataUntil: '2026-12-01T10:55:00Z',
      metrics: [
        { metric: 'hyperdrive.queries', used: 91204, last60: 120 },
        { metric: 'workers.requests', used: 62000, last60: 500 },
        { metric: 'kv.reads', used: 45000, last60: 100 },
        { metric: 'kv.writes', used: 812, last60: 3 },
        { metric: 'kv.deletes', used: 20, last60: 0 },
        { metric: 'kv.lists', used: 0, last60: 0 },
      ],
    });
  });

  it('gives 0 for every KV metric on an empty KV day', () => {
    expect(parseUsage(fixture('empty-kv-day.json'), ALL)).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-01',
      dataUntil: '2026-12-01T10:40:00Z',
      metrics: [
        { metric: 'hyperdrive.queries', used: 100, last60: 5 },
        { metric: 'workers.requests', used: 200, last60: 0 },
        { metric: 'kv.reads', used: 0, last60: 0 },
        { metric: 'kv.writes', used: 0, last60: 0 },
        { metric: 'kv.deletes', used: 0, last60: 0 },
        { metric: 'kv.lists', used: 0, last60: 0 },
      ],
    });
  });

  it('turns a response without the fields of a requested metric into a UsageError', () => {
    expect(() => parseUsage(fixture('kv-and-hyperdrive.json'), ALL)).toThrow('unexpected GraphQL response: workers_requests_day is missing');
  });

  it('turns a GraphQL errors array into a UsageError', () => {
    expect(() => parseUsage(fixture('graphql-error.json'), REQUEST)).toThrow(UsageError);
    expect(() => parseUsage(fixture('graphql-error.json'), REQUEST)).toThrow('GraphQL: not authorized for that account');
  });

  it('turns an empty accounts array into a UsageError', () => {
    expect(() => parseUsage(fixture('no-account.json'), REQUEST)).toThrow(new UsageError(`the token cannot read account ${ACCOUNT}`));
  });

  it('turns any other shape into a UsageError', () => {
    for (const json of [null, 'text', {}, { data: { viewer: {} } }, { data: { viewer: { accounts: [{}] } } }, { data: { viewer: { accounts: [{ hyperdrive_queries_day: [{ count: 'x' }], hyperdrive_queries_min: [] }] } } }]) {
      expect(() => parseUsage(json, REQUEST), JSON.stringify(json)).toThrow(/^unexpected GraphQL response: /);
    }
  });
});

const ids = (product: string) => METRICS.filter((m) => m.id.startsWith(`${product}.`));
/** The paid reads of one product on 2026-12-05 at 10:57:31 UTC, with the period from 2026-11-23. */
const productRead = (product: string) => ({ ...PAID, metrics: ids(product) });

describe('the D1, Durable Objects and Queues reads', () => {
  it('filters D1 on datetimeHour and reads hour rows for the rate', () => {
    const { query } = usageQuery(productRead('d1'));
    expect(query).toContain('d1_rows_read_day: d1AnalyticsAdaptiveGroups(limit: 1, filter: { datetimeHour_geq: $start, datetimeHour_lt: $until }) { sum { rowsRead } }');
    expect(query).toContain(
      'd1_rows_read_hour: d1AnalyticsAdaptiveGroups(limit: 200, filter: { datetimeHour_geq: $recent, datetimeHour_lt: $until }, orderBy: [datetimeHour_DESC]) { sum { rowsRead } dimensions { datetimeHour } }',
    );
    expect(query).toContain('d1_rows_written_period: d1AnalyticsAdaptiveGroups(limit: 1, filter: { datetimeHour_geq: $period, datetimeHour_lt: $until }) { sum { rowsWritten } }');
    expect(query).not.toContain('d1_rows_read_min');
  });

  it('reads a storage gauge as the newest max value of the last 2 days, one field with no rate and no period total', () => {
    const { query, variables } = usageQuery(productRead('d1'));
    expect(query).toContain('$gauge: Time!');
    expect(variables.gauge).toBe('2026-12-03T10:57:31Z');
    expect(query).toContain(
      'd1_storage_now: d1StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $gauge, datetime_lt: $until }, orderBy: [datetime_DESC]) { max { databaseSizeBytes } dimensions { datetime databaseId } }',
    );
    expect(query).not.toMatch(/d1_storage_(day|min|hour|period)/);
    const durable = usageQuery(productRead('do')).query;
    expect(durable).toContain(
      'do_storage_now: durableObjectsStorageGroups(limit: 1, filter: { datetime_geq: $gauge, datetime_lt: $until }, orderBy: [datetime_DESC]) { max { storedBytes } dimensions { datetime } }',
    );
    expect(usageQuery(ALL).variables).not.toHaveProperty('gauge');
    expect(usageQuery(ALL).query).not.toContain('$gauge');
  });

  it('filters the Durable Objects periodic metrics on datetimeMinute, and the requests and Queues on datetime', () => {
    const durable = usageQuery(productRead('do')).query;
    expect(durable).toContain('do_duration_day: durableObjectsPeriodicGroups(limit: 1, filter: { datetimeMinute_geq: $start, datetimeMinute_lt: $until }) { sum { duration } }');
    expect(durable).toContain(
      'do_rows_written_min: durableObjectsPeriodicGroups(limit: 200, filter: { datetimeMinute_geq: $recent, datetimeMinute_lt: $until }, orderBy: [datetimeMinute_DESC]) { sum { rowsWritten } dimensions { datetimeMinute } }',
    );
    expect(durable).toContain('do_requests_period: durableObjectsInvocationsAdaptiveGroups(limit: 1, filter: { datetime_geq: $period, datetime_lt: $until }) { sum { requests } }');
    expect(usageQuery(productRead('queues')).query).toContain(
      'queues_operations_day: queueMessageOperationsAdaptiveGroups(limit: 1, filter: { datetime_geq: $start, datetime_lt: $until }) { sum { billableOperations } }',
    );
  });

  it('projects D1 from the last full hour, and adds the newest size of each database', () => {
    expect(parseUsage(fixture('d1.json'), productRead('d1'))).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-05',
      // Hour rows give no data time.
      dataUntil: '2026-12-05T10:57:31.000Z',
      metrics: [
        // The 10:00 hour is not over at 10:57; the 09:00 hour is the last full one.
        { metric: 'd1.rows_read', used: 1_200_000, last60: 240_000, periodUsed: 900_000_000 },
        { metric: 'd1.rows_written', used: 30_000, last60: 6_000, periodUsed: 4_000_000 },
        // 3.0 GB (the newest size of the first database) + 0.5 GB.
        { metric: 'd1.storage', used: 3_500_000_000, last60: 0, periodUsed: 3_500_000_000 },
      ],
    });
  });

  it('gives 0 for the last full hour when it has no row', () => {
    const json = fixture('d1.json') as { data: { viewer: { accounts: Record<string, unknown[]>[] } } };
    const account = json.data.viewer.accounts[0]!;
    account.d1_rows_read_hour = account.d1_rows_read_hour!.slice(0, 1);
    expect(parseUsage(json, productRead('d1')).metrics[0]).toEqual({ metric: 'd1.rows_read', used: 1_200_000, last60: 0, periodUsed: 900_000_000 });
  });

  it('reads the Durable Objects duration in GB-s as it comes, and the stored bytes', () => {
    expect(parseUsage(fixture('durable-objects.json'), productRead('do'))).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-05',
      dataUntil: '2026-12-05T10:52:00Z',
      metrics: [
        { metric: 'do.requests', used: 80_000, last60: 500, periodUsed: 950_000 },
        // 1,234.57 GB-s today, 10.25 + 5.5 in the last 60 minutes, 401,234.4 in the period.
        { metric: 'do.duration', used: 1235, last60: 16, periodUsed: 401_234 },
        { metric: 'do.rows_read', used: 4_000_000, last60: 0, periodUsed: 30_000_000 },
        { metric: 'do.rows_written', used: 95_000, last60: 50, periodUsed: 2_000_000 },
        { metric: 'do.storage', used: 4_500_000_000, last60: 0, periodUsed: 4_500_000_000 },
      ],
    });
  });

  it('reads the Queues billable operations', () => {
    expect(parseUsage(fixture('queues.json'), productRead('queues')).metrics).toEqual([{ metric: 'queues.operations', used: 7100, last60: 60, periodUsed: 9263 }]);
  });

  it('gives 0 for a gauge with no sample, and no period total without a period', () => {
    const empty = { data: { viewer: { accounts: [{ do_storage_now: [] }] } } };
    expect(parseUsage(empty, { ...REQUEST, metrics: METRICS.filter((m) => m.id === 'do.storage') }).metrics).toEqual([{ metric: 'do.storage', used: 0, last60: 0 }]);
  });
});

describe('productGroups', () => {
  it('gives one group for each product, in table order, so no request passes the 30-field cap', () => {
    const groups = productGroups(METRICS);
    expect(groups.map((g) => [g.product, g.metrics.map((m) => m.id)])).toEqual([
      ['Hyperdrive', ['hyperdrive.queries']],
      ['Workers', ['workers.requests', 'workers.cpu']],
      ['KV', ['kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists']],
      ['D1', ['d1.rows_read', 'd1.rows_written', 'd1.storage']],
      ['Durable Objects', ['do.requests', 'do.duration', 'do.rows_read', 'do.rows_written', 'do.storage']],
      ['Queues', ['queues.operations']],
    ]);
    for (const group of groups) {
      const fields = usageQuery({ ...PAID, metrics: group.metrics }).query.match(/^ {6}\w+: /gm) ?? [];
      expect(fields.length, group.product).toBeLessThanOrEqual(30);
    }
  });
});

describe('mergeReadings', () => {
  const read = (dataUntil: string, metric: MetricId, used: number) => ({ accountId: ACCOUNT, day: '2026-12-05', dataUntil, metrics: [{ metric, used, last60: 0 }] });
  const request = { ...PAID, metrics: [metric('hyperdrive.queries'), metric('d1.rows_read'), metric('queues.operations')] };

  it('joins the metrics in request order, with the newest data time of the products that have one', () => {
    const merged = mergeReadings(request, [
      { product: 'Queues', reading: read('2026-12-05T10:55:00Z', 'queues.operations', 3) },
      { product: 'Hyperdrive', reading: read('2026-12-05T10:54:00Z', 'hyperdrive.queries', 1) },
      // A product with no minute rows gives the read time, which is no data time.
      { product: 'D1', reading: read('2026-12-05T10:57:31.000Z', 'd1.rows_read', 2) },
    ]);
    expect(merged).toEqual({
      accountId: ACCOUNT,
      day: '2026-12-05',
      dataUntil: '2026-12-05T10:55:00Z',
      metrics: [
        { metric: 'hyperdrive.queries', used: 1, last60: 0 },
        { metric: 'd1.rows_read', used: 2, last60: 0 },
        { metric: 'queues.operations', used: 3, last60: 0 },
      ],
    });
  });

  it('names each failed product in errors and keeps the metrics of the others', () => {
    const merged = mergeReadings(request, [
      { product: 'Hyperdrive', reading: read('2026-12-05T10:54:00Z', 'hyperdrive.queries', 1) },
      { product: 'D1', error: 'Cloudflare GraphQL answered HTTP 500' },
      { product: 'Queues', reading: read('2026-12-05T10:55:00Z', 'queues.operations', 3) },
    ]);
    expect(merged.metrics.map((m) => m.metric)).toEqual(['hyperdrive.queries', 'queues.operations']);
    expect(merged.errors).toEqual(['D1: Cloudflare GraphQL answered HTTP 500']);
  });

  it('throws one UsageError when every product fails, with each distinct message once', () => {
    expect(() =>
      mergeReadings(request, [
        { product: 'Hyperdrive', error: 'GraphQL: not authorized for that account' },
        { product: 'D1', error: 'GraphQL: not authorized for that account' },
      ]),
    ).toThrow(new UsageError('GraphQL: not authorized for that account'));
    expect(() =>
      mergeReadings(request, [
        { product: 'Hyperdrive', error: 'a' },
        { product: 'D1', error: 'b' },
      ]),
    ).toThrow(new UsageError('Hyperdrive: a; D1: b'));
  });
});
