// Phase 1 and 5 (#24): the GraphQL query for one account and one UTC day, and the parser of its
// response.
// The responses are JSON fixtures with an example account ID.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../../src/modules/usage/core/api.js';
import { METRICS, type MetricId, type MetricRow } from '../../src/modules/usage/core/limits.js';
import { GRAPHQL_URL, parseUsage, usageQuery } from '../../src/modules/usage/core/query.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const UNTIL = new Date('2026-12-01T10:57:31.456Z');
const REQUEST = { accountId: ACCOUNT, metrics: METRICS.filter((m) => m.id === 'hyperdrive.queries'), day: '2026-12-01', until: UNTIL };

const metric = (id: MetricId): MetricRow => {
  const row = METRICS.find((m) => m.id === id);
  if (row === undefined) throw new Error(`no metric ${id}`);
  return row;
};
const KV_READS = metric('kv.reads');
/** A read of every metric in the limits table, as `usage check` sends it. */
const ALL = { ...REQUEST, metrics: METRICS };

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
