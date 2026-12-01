// The GraphQL query for the usage of one account on one UTC day, and the parser of its response.
// Each metric row of the limits table gets two aliased fields: the day total up to `until`, and
// the per-minute rows of the 2 hours before `until`, from which the parser takes the count of the
// last 60 minutes of data. Both are generic over the rows, so a new metric needs no code here.
// Core module: no Node-only API here, so a Worker can run it.
import { UsageError, type MetricReading, type UsageReading, type UsageRequest } from './api.js';
import type { MetricRow } from './limits.js';

export const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

/** How far back the minute rows go before `until`. */
const RECENT_MS = 2 * 60 * 60 * 1000;
/** The window of the rate: the minutes after newest - 60 min. */
const RATE_MS = 60 * 60 * 1000;
/** The most minute rows one field returns; 2 hours have 120. */
const MINUTE_ROWS = 200;

type Read = Omit<UsageRequest, 'token'>;

/** The alias stem of a metric: its id with `.` replaced by `_`. */
const alias = (metric: MetricRow) => metric.id.replaceAll('.', '_');

/** An ISO time at seconds precision, as the GraphQL `Time` type takes it. */
const toTime = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The selection of the number in one group. */
const selection = (metric: MetricRow) => (metric.field === 'count' ? 'count' : 'sum { requests }');

function filter(metric: MetricRow, from: '$start' | '$recent'): string {
  const action = metric.actionType === undefined ? '' : `, actionType: "${metric.actionType}"`;
  return `{ datetime_geq: ${from}, datetime_lt: $until${action} }`;
}

/** The query text and variables that read `request.metrics` of one account. */
export function usageQuery(request: Read): { query: string; variables: Record<string, string> } {
  const fields = request.metrics.flatMap((metric) => [
    `${alias(metric)}_day: ${metric.dataset}(limit: 1, filter: ${filter(metric, '$start')}) { ${selection(metric)} }`,
    `${alias(metric)}_min: ${metric.dataset}(limit: ${MINUTE_ROWS}, filter: ${filter(metric, '$recent')}, orderBy: [datetimeMinute_DESC]) { ${selection(metric)} dimensions { datetimeMinute } }`,
  ]);
  const query = [
    'query($account: String!, $start: Time!, $until: Time!, $recent: Time!) {',
    '  viewer {',
    '    accounts(filter: { accountTag: $account }) {',
    ...fields.map((field) => `      ${field}`),
    '    }',
    '  }',
    '}',
  ].join('\n');
  return {
    query,
    variables: {
      account: request.accountId,
      start: `${request.day}T00:00:00Z`,
      until: toTime(request.until),
      recent: toTime(new Date(request.until.getTime() - RECENT_MS)),
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function bad(what: string): never {
  throw new UsageError(`unexpected GraphQL response: ${what}`);
}

/** The number in one group: `count` or `sum.requests`. */
function groupValue(group: unknown, metric: MetricRow, where: string): number {
  if (!isObject(group)) bad(`${where} is not an object`);
  const value = metric.field === 'count' ? group.count : isObject(group.sum) ? group.sum.requests : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) bad(`${where} has no ${metric.field} number`);
  return value;
}

function groups(account: Record<string, unknown>, key: string): unknown[] {
  const value = account[key];
  if (!Array.isArray(value)) bad(`${key} is missing`);
  return value;
}

interface MinuteRow {
  minute: string;
  at: number;
  value: number;
}

/**
 * The reading in a GraphQL response to `usageQuery(request)`. Throws UsageError for a GraphQL
 * `errors` array, an account the token cannot read, or any other shape.
 */
export function parseUsage(json: unknown, request: Read): UsageReading {
  if (!isObject(json)) bad('not an object');
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const first: unknown = json.errors[0];
    const message = isObject(first) && typeof first.message === 'string' ? first.message : JSON.stringify(first);
    throw new UsageError(`GraphQL: ${message}`);
  }
  const viewer = isObject(json.data) ? json.data.viewer : undefined;
  const accounts = isObject(viewer) ? viewer.accounts : undefined;
  if (!Array.isArray(accounts)) bad('no data.viewer.accounts');
  if (accounts.length === 0) throw new UsageError(`the token cannot read account ${request.accountId}`);
  const account: unknown = accounts[0];
  if (!isObject(account)) bad('the account is not an object');

  const read = request.metrics.map((metric) => {
    const stem = alias(metric);
    const day = groups(account, `${stem}_day`);
    const used = day.length === 0 ? 0 : groupValue(day[0], metric, `${stem}_day`);
    const minutes = groups(account, `${stem}_min`).map((row): MinuteRow => {
      const minute = isObject(row) && isObject(row.dimensions) ? row.dimensions.datetimeMinute : undefined;
      const at = typeof minute === 'string' ? Date.parse(minute) : NaN;
      if (typeof minute !== 'string' || Number.isNaN(at)) bad(`${stem}_min has a row without datetimeMinute`);
      return { minute, at, value: groupValue(row, metric, `${stem}_min`) };
    });
    return { metric, used, minutes };
  });

  const newest = read.flatMap((r) => r.minutes).reduce<MinuteRow | undefined>((max, row) => (max === undefined || row.at > max.at ? row : max), undefined);
  const metrics = read.map(({ metric, used, minutes }): MetricReading => {
    const last60 = newest === undefined ? 0 : minutes.filter((row) => row.at > newest.at - RATE_MS).reduce((sum, row) => sum + row.value, 0);
    return { metric: metric.id, used, last60 };
  });
  return {
    accountId: request.accountId,
    day: request.day,
    dataUntil: newest?.minute ?? request.until.toISOString(),
    metrics,
  };
}
