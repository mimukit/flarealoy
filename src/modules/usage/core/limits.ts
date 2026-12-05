// The usage limits table: one row for each metric that flarealoy watches, with its Cloudflare
// GraphQL dataset, its filter time field, its rate rows (minute or hour), its kind (a total or a
// storage gauge), its Free plan daily limit, its Workers Paid included amount and overage price,
// and the docs pages the numbers come from. limitsFor gives an account the limits of its plan:
// the daily limits on Free (00:00 to 00:00 UTC), the included amounts of the billing period on
// Workers Paid. The account limit overrides (core_accounts.limits) change a limit for one account.
// The query (query.ts) and the alert math (evaluate.ts) read only this table, so a new metric is a
// new row.
// Core module: no Node-only API here, so a Worker can run it.
import { AccountError, type Account } from '../../../core/accounts.js';

export type MetricId =
  | 'hyperdrive.queries'
  | 'workers.requests'
  | 'kv.reads'
  | 'kv.writes'
  | 'kv.deletes'
  | 'kv.lists'
  | 'workers.cpu'
  | 'd1.rows_read'
  | 'd1.rows_written'
  | 'd1.storage'
  | 'do.requests'
  | 'do.duration'
  | 'do.rows_read'
  | 'do.rows_written'
  | 'do.storage'
  | 'queues.operations';

/** The Workers Paid amount of one metric for one billing period. */
export interface PaidLimit {
  /** The amount included in the $5 base price for one billing period, in the metric's unit. */
  included: number;
  /** A total: the overage price in USD for each million units above `included`. */
  pricePerMillion?: number;
  /** A storage gauge (bytes): the price in USD for each GB-month above `included` (1 GB = 10^9 bytes). */
  pricePerGbMonth?: number;
  /** The Cloudflare pricing page that gives the amount and the price. */
  source: string;
  /** The date the amount and the price were checked against `source`, as YYYY-MM-DD. */
  checked: string;
}

/** One metric with a plan limit. */
export interface MetricRow {
  id: MetricId;
  /** The name in alerts and tables, such as `Hyperdrive queries`. */
  label: string;
  /** The GraphQL Analytics dataset that counts the metric. */
  dataset:
    | 'hyperdriveQueriesAdaptiveGroups'
    | 'workersInvocationsAdaptive'
    | 'kvOperationsAdaptiveGroups'
    | 'd1AnalyticsAdaptiveGroups'
    | 'd1StorageAdaptiveGroups'
    | 'durableObjectsInvocationsAdaptiveGroups'
    | 'durableObjectsPeriodicGroups'
    | 'durableObjectsStorageGroups'
    | 'queueMessageOperationsAdaptiveGroups';
  /** Where the number is in one group of the dataset: `count`, `sum.<name>` or `max.<name>`. */
  field: 'count' | `sum.${string}` | `max.${string}`;
  /** The time field of the dataset filter: `<timeField>_geq` and `<timeField>_lt`. */
  timeField: 'datetime' | 'datetimeHour' | 'datetimeMinute';
  /**
   * The rows of the rate (the projection): `minute` reads the last 60 minutes, `hour` (a dataset
   * with hourly data only, D1) reads the last full hour. Null for a gauge, which has no rate.
   */
  granularity: 'minute' | 'hour' | null;
  /**
   * `total`: a count that adds up over the period. `gauge`: a size (storage), the newest value,
   * measured with no projection and alerted once a UTC day while it stays above a level.
   */
  kind: 'total' | 'gauge';
  /** A gauge for each item of this dimension (one per D1 database): the newest value of each, added up. */
  gaugeKey?: 'databaseId';
  /** The GraphQL number divided by this is the metric's unit: 1000 turns CPU µs into ms. Default 1. */
  divisor?: number;
  /** The unit after a number in alerts and tables, such as `ms`; none for a count. `bytes` prints as kB, MB or GB. */
  unit?: string;
  /** KV only: the actionType filter of the dataset. */
  actionType?: 'read' | 'write' | 'delete' | 'list';
  /** The Free plan limit for one UTC day, which resets at 00:00 UTC; null when Free has none. */
  freeLimit: number | null;
  /** The Workers Paid amount for one billing period; null when Workers Paid has no limit. */
  paid: PaidLimit | null;
  /** The Cloudflare docs page that gives the Free limit (or the pricing page without one). */
  source: string;
  /** The date the Free limit was checked against `source`, as YYYY-MM-DD. */
  checked: string;
}

const WORKERS_PRICING = 'https://developers.cloudflare.com/workers/platform/pricing/';
const KV_PRICING = 'https://developers.cloudflare.com/kv/platform/pricing/';
const D1_PRICING = 'https://developers.cloudflare.com/d1/platform/pricing/';
const DO_PRICING = 'https://developers.cloudflare.com/durable-objects/platform/pricing/';
const QUEUES_PRICING = 'https://developers.cloudflare.com/queues/platform/pricing/';
const PAID_CHECKED = '2026-12-05';
const paid = (included: number, pricePerMillion: number, source: string): PaidLimit => ({ included, pricePerMillion, source, checked: PAID_CHECKED });
/** The rows of the older datasets: filtered on datetime, with minute rows for the rate. */
const MINUTE_TOTAL = { timeField: 'datetime', granularity: 'minute', kind: 'total' } as const;
/** 5 GB, in bytes: the storage of D1 and of Durable Objects on both plans (1 GB = 10^9 bytes). */
const FIVE_GB = 5_000_000_000;
/** A storage row: the newest size in bytes against 5 GB on both plans, and its GB-month price on Workers Paid. */
const storage = (pricePerGbMonth: number, source: string) =>
  ({
    timeField: 'datetime',
    granularity: null,
    kind: 'gauge',
    unit: 'bytes',
    freeLimit: FIVE_GB,
    paid: { included: FIVE_GB, pricePerGbMonth, source, checked: PAID_CHECKED },
    source,
    checked: PAID_CHECKED,
  }) as const;
/** A row of the D1, Durable Objects or Queues pricing page, checked 2026-12-05. */
const priced = (freeLimit: number, included: number, pricePerMillion: number, source: string) => ({ freeLimit, paid: paid(included, pricePerMillion, source), source, checked: PAID_CHECKED });

/** Every metric flarealoy watches. */
export const METRICS: readonly MetricRow[] = [
  {
    id: 'hyperdrive.queries',
    label: 'Hyperdrive queries',
    dataset: 'hyperdriveQueriesAdaptiveGroups',
    field: 'count',
    ...MINUTE_TOTAL,
    freeLimit: 100000,
    // Workers Paid has no Hyperdrive query limit (the Hyperdrive pricing page, checked 2026-12-05).
    paid: null,
    source: 'https://developers.cloudflare.com/hyperdrive/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'workers.requests',
    label: 'Workers requests',
    dataset: 'workersInvocationsAdaptive',
    field: 'sum.requests',
    ...MINUTE_TOTAL,
    freeLimit: 100000,
    paid: paid(10_000_000, 0.3, WORKERS_PRICING),
    source: 'https://developers.cloudflare.com/workers/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.reads',
    label: 'KV reads',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    ...MINUTE_TOTAL,
    actionType: 'read',
    freeLimit: 100000,
    paid: paid(10_000_000, 0.5, KV_PRICING),
    source: 'https://developers.cloudflare.com/kv/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.writes',
    label: 'KV writes',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    ...MINUTE_TOTAL,
    actionType: 'write',
    freeLimit: 1000,
    paid: paid(1_000_000, 5, KV_PRICING),
    source: 'https://developers.cloudflare.com/kv/platform/limits/',
    checked: '2026-12-01',
  },
  // The KV limits page gives no Free plan number for deletes and lists; the pricing page does.
  {
    id: 'kv.deletes',
    label: 'KV deletes',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    ...MINUTE_TOTAL,
    actionType: 'delete',
    freeLimit: 1000,
    paid: paid(1_000_000, 5, KV_PRICING),
    source: 'https://developers.cloudflare.com/kv/platform/pricing/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.lists',
    label: 'KV lists',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    ...MINUTE_TOTAL,
    actionType: 'list',
    freeLimit: 1000,
    paid: paid(1_000_000, 5, KV_PRICING),
    source: 'https://developers.cloudflare.com/kv/platform/pricing/',
    checked: '2026-12-01',
  },
  // Workers Paid only: the Free plan has no daily CPU time total.
  {
    id: 'workers.cpu',
    label: 'Workers CPU time',
    dataset: 'workersInvocationsAdaptive',
    field: 'sum.cpuTimeUs',
    ...MINUTE_TOTAL,
    divisor: 1000,
    unit: 'ms',
    freeLimit: null,
    paid: paid(30_000_000, 0.02, WORKERS_PRICING),
    source: WORKERS_PRICING,
    checked: PAID_CHECKED,
  },
  // D1 has hourly data only: the filter is on datetimeHour, and the rate is the last full hour.
  { id: 'd1.rows_read', label: 'D1 rows read', dataset: 'd1AnalyticsAdaptiveGroups', field: 'sum.rowsRead', timeField: 'datetimeHour', granularity: 'hour', kind: 'total', ...priced(5_000_000, 25_000_000_000, 0.001, D1_PRICING) },
  { id: 'd1.rows_written', label: 'D1 rows written', dataset: 'd1AnalyticsAdaptiveGroups', field: 'sum.rowsWritten', timeField: 'datetimeHour', granularity: 'hour', kind: 'total', ...priced(100_000, 50_000_000, 1, D1_PRICING) },
  // The 5 GB is the total of every database, so the gauge adds up the newest size of each.
  { id: 'd1.storage', label: 'D1 storage', dataset: 'd1StorageAdaptiveGroups', field: 'max.databaseSizeBytes', ...storage(0.75, D1_PRICING), gaugeKey: 'databaseId' },
  { id: 'do.requests', label: 'Durable Objects requests', dataset: 'durableObjectsInvocationsAdaptiveGroups', field: 'sum.requests', ...MINUTE_TOTAL, ...priced(100_000, 1_000_000, 0.15, DO_PRICING) },
  // The GraphQL schema describes durableObjectsPeriodicGroups.sum.duration as "Sum of Duration -
  // GB*s, weighted by the configured Durable Object memory limit" (128 MB by default), so the
  // number is already in GB-s and needs no divisor. test/usage/fixtures/durable-objects.json records it.
  {
    id: 'do.duration',
    label: 'Durable Objects duration',
    dataset: 'durableObjectsPeriodicGroups',
    field: 'sum.duration',
    timeField: 'datetimeMinute',
    granularity: 'minute',
    kind: 'total',
    unit: 'GB-s',
    ...priced(13_000, 400_000, 12.5, DO_PRICING),
  },
  { id: 'do.rows_read', label: 'Durable Objects rows read', dataset: 'durableObjectsPeriodicGroups', field: 'sum.rowsRead', timeField: 'datetimeMinute', granularity: 'minute', kind: 'total', ...priced(5_000_000, 25_000_000_000, 0.001, DO_PRICING) },
  { id: 'do.rows_written', label: 'Durable Objects rows written', dataset: 'durableObjectsPeriodicGroups', field: 'sum.rowsWritten', timeField: 'datetimeMinute', granularity: 'minute', kind: 'total', ...priced(100_000, 50_000_000, 1, DO_PRICING) },
  // Durable Objects storage is one account-wide number in each sample.
  { id: 'do.storage', label: 'Durable Objects storage', dataset: 'durableObjectsStorageGroups', field: 'max.storedBytes', ...storage(0.2, DO_PRICING) },
  { id: 'queues.operations', label: 'Queues operations', dataset: 'queueMessageOperationsAdaptiveGroups', field: 'sum.billableOperations', ...MINUTE_TOTAL, ...priced(10_000, 1_000_000, 0.4, QUEUES_PRICING) },
];

/** The metric ids of METRICS, in table order. */
export const METRIC_IDS: readonly string[] = METRICS.map((m) => m.id);

/** One metric with the limit that applies to one account, and the period of that limit. */
export interface AccountLimit {
  metric: MetricRow;
  /**
   * The limit for the period: the Free daily limit, the Workers Paid included amount, or the
   * account's override. Null when the plan has no limit (Hyperdrive on Workers Paid): the total
   * is still read and stored, and no alert goes out.
   */
  limit: number | null;
  /** True when the account's override sets the limit. */
  overridden: boolean;
  /** `day`: a Free daily limit. `period`: a Workers Paid amount for the billing period. */
  kind: 'day' | 'period';
  /** The start and the end of the period, as ISO text at seconds precision; the end is exclusive. */
  periodStart: string;
  periodEnd: string;
  /** Where the read of the period total starts: periodStart, or periodEnd - 32 days for a longer period. */
  readFrom: string;
  /** True when readFrom is after periodStart, so the total misses the start of the period. */
  partial: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest time range of one GraphQL Analytics read (`maxDuration`, 2,764,800 s). */
export const MAX_READ_MS = 32 * DAY_MS;

/** An ISO time at seconds precision, as the GraphQL `Time` type takes it. */
export const toTime = (date: Date | number) => new Date(date).toISOString().replace(/\.\d{3}Z$/, 'Z');

const isLimit = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Parses core_accounts.limits text; ignores unknown keys and values that are not positive safe integers. */
export function parseOverrides(text: string | null): Partial<Record<MetricId, number>> {
  if (text === null) return {};
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return {};
  const overrides: Partial<Record<MetricId, number>> = {};
  for (const [key, value] of Object.entries(json)) {
    if (METRIC_IDS.includes(key) && isLimit(value)) overrides[key as MetricId] = value;
  }
  return overrides;
}

/** The period of the limits of an account at `now`. */
type Period = Pick<AccountLimit, 'kind' | 'periodStart' | 'periodEnd' | 'readFrom' | 'partial'>;

/**
 * The period at `now`: the UTC day on Free. On Workers Paid, the stored billing period when it
 * holds `now`, else the calendar month (UTC). A period longer than 32 days reads from its end - 32
 * days and is partial.
 */
function periodOf(account: Partial<Pick<Account, 'plan' | 'periodStart' | 'periodEnd'>>, now: Date): Period {
  const at = now.getTime();
  if (account.plan !== 'paid') {
    const start = Math.floor(at / DAY_MS) * DAY_MS;
    return { kind: 'day', periodStart: toTime(start), periodEnd: toTime(start + DAY_MS), readFrom: toTime(start), partial: false };
  }
  let start = Date.parse(account.periodStart ?? '');
  let end = Date.parse(account.periodEnd ?? '');
  if (!(start <= at && at < end)) {
    start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  }
  const readFrom = Math.max(start, end - MAX_READ_MS);
  return { kind: 'period', periodStart: toTime(start), periodEnd: toTime(end), readFrom: toTime(readFrom), partial: readFrom > start };
}

/**
 * The limits of an account at `now`. A free account gets every metric with a Free limit, for the
 * UTC day. A paid account gets every metric at its included amount for the billing period
 * (Hyperdrive with no limit). An override replaces the limit of the current plan, and gives a
 * free account a limit on a metric that Free does not limit.
 */
export function limitsFor(account: Pick<Account, 'plan' | 'limits'> & Partial<Pick<Account, 'periodStart' | 'periodEnd'>>, now: Date): AccountLimit[] {
  const overrides = parseOverrides(account.limits);
  const period = periodOf(account, now);
  const paidPlan = account.plan === 'paid';
  return METRICS.filter((metric) => paidPlan || metric.freeLimit !== null || overrides[metric.id] !== undefined).map((metric) => {
    const override = overrides[metric.id];
    const planLimit = paidPlan ? (metric.paid?.included ?? null) : metric.freeLimit;
    return { metric, limit: override ?? planLimit, overridden: override !== undefined, ...period };
  });
}

/**
 * `account set --limit` support: applies `<metric>=<n|default>` specs, in order, to the current
 * JSON text and returns the new text, or null when no override is left. Throws AccountError
 * (exit 2) for an unknown metric id or a value that is not a positive integer or `default`.
 */
export function applyLimitSpecs(current: string | null, specs: readonly string[]): string | null {
  const overrides = parseOverrides(current);
  for (const spec of specs) {
    const at = spec.indexOf('=');
    if (at < 0) throw new AccountError(`--limit takes <metric>=<n|default>, got: ${spec}`);
    const id = spec.slice(0, at);
    const value = spec.slice(at + 1);
    if (!METRIC_IDS.includes(id)) throw new AccountError(`unknown metric: ${id}; the metrics are ${METRIC_IDS.join(', ')}`);
    if (value === 'default') {
      delete overrides[id as MetricId];
      continue;
    }
    const limit = /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
    if (!isLimit(limit)) throw new AccountError(`the limit of ${id} is a positive integer or default, got: ${value}`);
    overrides[id as MetricId] = limit;
  }
  const ordered = METRICS.filter((m) => overrides[m.id] !== undefined).map((m) => [m.id, overrides[m.id]] as const);
  return ordered.length === 0 ? null : JSON.stringify(Object.fromEntries(ordered));
}
