// The GraphQL query for the usage of one account on one UTC day, and the parser of its response.
// Each total row of the limits table gets two aliased fields: the day total up to `until`, and the
// rate rows of the 2 hours before `until`. For a minute row, the parser takes the count of the
// last 60 minutes of data; for an hour row (D1 has hourly data only), the count of the last full
// hour. A read with a `period` (a paid account) adds a third: the total from the period start up to
// `until` (GraphQL `maxDuration` is 32 days, so limitsFor caps the start). A gauge row (storage)
// gets one field instead: the newest `max` value of the last 2 days. Every field filters on the
// row's time field. All of it is generic over the rows, so a new metric needs no code here.
// One request reads one product (productGroups), because the fields of every metric pass the
// 30-field cap of one query; mergeReadings joins the answers.
// Core module: no Node-only API here, so a Worker can run it.
import { UsageError, type MetricReading, type UsageReading, type UsageRequest } from './api.js';
import { toTime, type MetricRow } from './limits.js';

export const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

/** How far back the rate rows go before `until`. */
const RECENT_MS = 2 * 60 * 60 * 1000;
/** The window of the rate: the minutes after newest - 60 min, or one full hour. */
const RATE_MS = 60 * 60 * 1000;
/** The most rate rows one field returns; 2 hours have 120 minutes. */
const RATE_ROWS = 200;
/** How far back a gauge looks for its newest sample: storage samples can be hours apart. */
const GAUGE_MS = 2 * 24 * 60 * 60 * 1000;
/** The most samples of a gauge with one value per item (D1 databases): the newest of each item is read. */
const GAUGE_ROWS = 1000;

type Read = Omit<UsageRequest, 'token'>;

/** The alias stem of a metric: its id with `.` replaced by `_`. */
const alias = (metric: MetricRow) => metric.id.replaceAll('.', '_');

/** The aggregate and the name of a field: `count`, or `sum.<name>` / `max.<name>`. */
function fieldParts(metric: MetricRow): { agg: string; name: string } | undefined {
  if (metric.field === 'count') return undefined;
  const at = metric.field.indexOf('.');
  return { agg: metric.field.slice(0, at), name: metric.field.slice(at + 1) };
}

/** The selection of the number in one group: `count`, or `sum.<name>` as `sum { <name> }`. */
function selection(metric: MetricRow): string {
  const parts = fieldParts(metric);
  return parts === undefined ? 'count' : `${parts.agg} { ${parts.name} }`;
}

function filter(metric: MetricRow, from: '$start' | '$recent' | '$period' | '$gauge'): string {
  const action = metric.actionType === undefined ? '' : `, actionType: "${metric.actionType}"`;
  return `{ ${metric.timeField}_geq: ${from}, ${metric.timeField}_lt: $until${action} }`;
}

/** The dimension of the rate rows: datetimeMinute or datetimeHour. */
const rateDimension = (metric: MetricRow) => (metric.granularity === 'hour' ? 'datetimeHour' : 'datetimeMinute');
/** The alias suffix of the rate rows: `_min` or `_hour`. */
const rateSuffix = (metric: MetricRow) => (metric.granularity === 'hour' ? 'hour' : 'min');

/** The fields of one metric. */
function fields(metric: MetricRow, period: boolean): string[] {
  const stem = alias(metric);
  if (metric.kind === 'gauge') {
    const key = metric.gaugeKey === undefined ? '' : ` ${metric.gaugeKey}`;
    const limit = metric.gaugeKey === undefined ? 1 : GAUGE_ROWS;
    return [`${stem}_now: ${metric.dataset}(limit: ${limit}, filter: ${filter(metric, '$gauge')}, orderBy: [${metric.timeField}_DESC]) { ${selection(metric)} dimensions { ${metric.timeField}${key} } }`];
  }
  const dimension = rateDimension(metric);
  return [
    `${stem}_day: ${metric.dataset}(limit: 1, filter: ${filter(metric, '$start')}) { ${selection(metric)} }`,
    `${stem}_${rateSuffix(metric)}: ${metric.dataset}(limit: ${RATE_ROWS}, filter: ${filter(metric, '$recent')}, orderBy: [${dimension}_DESC]) { ${selection(metric)} dimensions { ${dimension} } }`,
    ...(period ? [`${stem}_period: ${metric.dataset}(limit: 1, filter: ${filter(metric, '$period')}) { ${selection(metric)} }`] : []),
  ];
}

/** The query text and variables that read `request.metrics` of one account. */
export function usageQuery(request: Read): { query: string; variables: Record<string, string> } {
  const period = request.period !== undefined;
  const gauge = request.metrics.some((metric) => metric.kind === 'gauge');
  const all = request.metrics.flatMap((metric) => fields(metric, period));
  const query = [
    `query($account: String!, $start: Time!, $until: Time!, $recent: Time!${period ? ', $period: Time!' : ''}${gauge ? ', $gauge: Time!' : ''}) {`,
    '  viewer {',
    '    accounts(filter: { accountTag: $account }) {',
    ...all.map((field) => `      ${field}`),
    '    }',
    '  }',
    '}',
  ].join('\n');
  const until = request.until.getTime();
  return {
    query,
    variables: {
      account: request.accountId,
      start: `${request.day}T00:00:00Z`,
      until: toTime(until),
      recent: toTime(until - RECENT_MS),
      ...(request.period === undefined ? {} : { period: toTime(new Date(request.period)) }),
      ...(gauge ? { gauge: toTime(until - GAUGE_MS) } : {}),
    },
  };
}

/** The product names, by the first part of the metric id. */
const PRODUCTS: Readonly<Record<string, string>> = {
  hyperdrive: 'Hyperdrive',
  workers: 'Workers',
  kv: 'KV',
  d1: 'D1',
  do: 'Durable Objects',
  queues: 'Queues',
};

/** The product of a metric, such as `D1`: the name of the first part of its id. */
export const productOf = (metric: MetricRow): string => {
  const prefix = metric.id.slice(0, metric.id.indexOf('.'));
  return PRODUCTS[prefix] ?? prefix;
};

/** The metrics of one product: one GraphQL request. */
export interface ProductGroup {
  product: string;
  metrics: MetricRow[];
}

/** The metrics in one group for each product, in the order of their first metric. */
export function productGroups(metrics: readonly MetricRow[]): ProductGroup[] {
  const groups: ProductGroup[] = [];
  for (const metric of metrics) {
    const product = productOf(metric);
    const group = groups.find((g) => g.product === product);
    if (group === undefined) groups.push({ product, metrics: [metric] });
    else group.metrics.push(metric);
  }
  return groups;
}

/** The answer to the request of one product: its reading, or the reason it failed. */
export type ProductResult = { product: string; reading: UsageReading } | { product: string; error: string };

/**
 * One reading from the answers of the product requests: the metrics in request order, and the
 * newest data time of the products that have one (a product with no minute rows gives the read
 * time). A failed product goes to `errors` as `<product>: <message>`, and its metrics are missing.
 * Throws UsageError when every product failed, with each distinct message once.
 */
export function mergeReadings(request: Read, results: readonly ProductResult[]): UsageReading {
  const readings = results.flatMap((r) => ('reading' in r ? [r.reading] : []));
  const failed = results.flatMap((r) => ('error' in r ? [r] : []));
  if (readings.length === 0 && failed.length > 0) {
    const messages = [...new Set(failed.map((f) => f.error))];
    throw new UsageError(messages.length === 1 ? (messages[0] as string) : failed.map((f) => `${f.product}: ${f.error}`).join('; '));
  }
  const readTime = request.until.toISOString();
  const times = readings.map((r) => r.dataUntil).filter((t) => t !== readTime);
  const dataUntil = times.reduce<string | undefined>((max, t) => (max === undefined || Date.parse(t) > Date.parse(max) ? t : max), undefined) ?? readTime;
  const metrics = request.metrics.flatMap((metric) => readings.flatMap((r) => r.metrics.filter((m) => m.metric === metric.id)));
  return {
    accountId: request.accountId,
    day: request.day,
    dataUntil,
    metrics,
    ...(failed.length === 0 ? {} : { errors: failed.map((f) => `${f.product}: ${f.error}`) }),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function bad(what: string): never {
  throw new UsageError(`unexpected GraphQL response: ${what}`);
}

/** The number in one group (`count`, a `sum` or a `max` field), in the metric's unit: divided by its divisor. */
function groupValue(group: unknown, metric: MetricRow, where: string): number {
  if (!isObject(group)) bad(`${where} is not an object`);
  const parts = fieldParts(metric);
  const aggregate = parts === undefined ? undefined : group[parts.agg];
  const value = parts === undefined ? group.count : isObject(aggregate) ? aggregate[parts.name] : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) bad(`${where} has no ${metric.field} number`);
  return value / (metric.divisor ?? 1);
}

/** The total of a `limit: 1` field: its one group, or 0 for none. */
function total(account: Record<string, unknown>, key: string, metric: MetricRow): number {
  const rows = groups(account, key);
  return rows.length === 0 ? 0 : groupValue(rows[0], metric, key);
}

function groups(account: Record<string, unknown>, key: string): unknown[] {
  const value = account[key];
  if (!Array.isArray(value)) bad(`${key} is missing`);
  return value;
}

/** A dimension of one row, as a string. */
function dimension(row: unknown, name: string): string | undefined {
  const value = isObject(row) && isObject(row.dimensions) ? row.dimensions[name] : undefined;
  return typeof value === 'string' ? value : undefined;
}

/**
 * The newest value of a gauge: the first row (newest first), or with a gaugeKey the first row of
 * each item, added up. 0 with no sample.
 */
function gaugeValue(account: Record<string, unknown>, metric: MetricRow): number {
  const key = `${alias(metric)}_now`;
  const rows = groups(account, key);
  if (metric.gaugeKey === undefined) return rows.length === 0 ? 0 : groupValue(rows[0], metric, key);
  const newest = new Map<string, number>();
  for (const row of rows) {
    const item = dimension(row, metric.gaugeKey);
    if (item === undefined) bad(`${key} has a row without ${metric.gaugeKey}`);
    if (!newest.has(item)) newest.set(item, groupValue(row, metric, key));
  }
  return [...newest.values()].reduce((sum, value) => sum + value, 0);
}

interface RateRow {
  time: string;
  at: number;
  value: number;
}

/** The rate rows of a total metric, with their time from the minute or the hour dimension. */
function rateRows(account: Record<string, unknown>, metric: MetricRow): RateRow[] {
  const key = `${alias(metric)}_${rateSuffix(metric)}`;
  const name = rateDimension(metric);
  return groups(account, key).map((row): RateRow => {
    const time = dimension(row, name);
    const at = time === undefined ? NaN : Date.parse(time);
    if (time === undefined || Number.isNaN(at)) bad(`${key} has a row without ${name}`);
    return { time, at, value: groupValue(row, metric, key) };
  });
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
    if (metric.kind === 'gauge') {
      const used = gaugeValue(account, metric);
      return { metric, used, rate: [] as RateRow[], periodUsed: request.period === undefined ? undefined : used };
    }
    const stem = alias(metric);
    const used = total(account, `${stem}_day`, metric);
    const periodUsed = request.period === undefined ? undefined : total(account, `${stem}_period`, metric);
    return { metric, used, rate: rateRows(account, metric), periodUsed };
  });

  // Only minute rows give the data time: an hour row covers an hour that may not be over.
  const newest = read
    .filter((r) => r.metric.granularity === 'minute')
    .flatMap((r) => r.rate)
    .reduce<RateRow | undefined>((max, row) => (max === undefined || row.at > max.at ? row : max), undefined);
  // The last full hour: the hour before the hour of `until`.
  const lastHour = Math.floor(request.until.getTime() / RATE_MS) * RATE_MS - RATE_MS;
  // A metric with a divisor (CPU µs to ms) or a float (GB-s) gives fractions; the totals are whole units.
  const metrics = read.map(({ metric, used, rate, periodUsed }): MetricReading => {
    const last60 =
      metric.granularity === 'hour'
        ? rate.filter((row) => row.at === lastHour).reduce((sum, row) => sum + row.value, 0)
        : newest === undefined
          ? 0
          : rate.filter((row) => row.at > newest.at - RATE_MS).reduce((sum, row) => sum + row.value, 0);
    return { metric: metric.id, used: Math.round(used), last60: Math.round(last60), ...(periodUsed === undefined ? {} : { periodUsed: Math.round(periodUsed) }) };
  });
  return {
    accountId: request.accountId,
    day: request.day,
    dataUntil: newest?.time ?? request.until.toISOString(),
    metrics,
  };
}
