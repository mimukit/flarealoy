// The usage limits table: one row for each metric that flarealoy watches, with its Cloudflare
// GraphQL dataset, its Free plan limit, its period and the docs page the limit comes from. The
// account limit overrides (core_accounts.limits) change a limit for one account. The query
// (query.ts) and the alert math (evaluate.ts) read only this table, so a new metric is a new row.
// Core module: no Node-only API here, so a Worker can run it.
import { AccountError, type Account } from '../../../core/accounts.js';

export type MetricId = 'hyperdrive.queries' | 'workers.requests' | 'kv.reads' | 'kv.writes' | 'kv.deletes' | 'kv.lists';

/** One metric with a plan limit. */
export interface MetricRow {
  id: MetricId;
  /** The name in alerts and tables, such as `Hyperdrive queries`. */
  label: string;
  /** The GraphQL Analytics dataset that counts the metric. */
  dataset: 'hyperdriveQueriesAdaptiveGroups' | 'workersInvocationsAdaptive' | 'kvOperationsAdaptiveGroups';
  /** Where the number is in one group of the dataset. */
  field: 'count' | 'sum.requests';
  /** KV only: the actionType filter of the dataset. */
  actionType?: 'read' | 'write' | 'delete' | 'list';
  /** The Free plan limit for one period. */
  freeLimit: number;
  /** The period of the limit; `day` resets at 00:00 UTC. */
  period: 'day';
  /** The Cloudflare docs page that gives the limit. */
  source: string;
  /** The date the limit was checked against `source`, as YYYY-MM-DD. */
  checked: string;
}

/** Every metric flarealoy watches. */
export const METRICS: readonly MetricRow[] = [
  {
    id: 'hyperdrive.queries',
    label: 'Hyperdrive queries',
    dataset: 'hyperdriveQueriesAdaptiveGroups',
    field: 'count',
    freeLimit: 100000,
    period: 'day',
    source: 'https://developers.cloudflare.com/hyperdrive/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'workers.requests',
    label: 'Workers requests',
    dataset: 'workersInvocationsAdaptive',
    field: 'sum.requests',
    freeLimit: 100000,
    period: 'day',
    source: 'https://developers.cloudflare.com/workers/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.reads',
    label: 'KV reads',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    actionType: 'read',
    freeLimit: 100000,
    period: 'day',
    source: 'https://developers.cloudflare.com/kv/platform/limits/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.writes',
    label: 'KV writes',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    actionType: 'write',
    freeLimit: 1000,
    period: 'day',
    source: 'https://developers.cloudflare.com/kv/platform/limits/',
    checked: '2026-12-01',
  },
  // The KV limits page gives no Free plan number for deletes and lists; the pricing page does.
  {
    id: 'kv.deletes',
    label: 'KV deletes',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    actionType: 'delete',
    freeLimit: 1000,
    period: 'day',
    source: 'https://developers.cloudflare.com/kv/platform/pricing/',
    checked: '2026-12-01',
  },
  {
    id: 'kv.lists',
    label: 'KV lists',
    dataset: 'kvOperationsAdaptiveGroups',
    field: 'sum.requests',
    actionType: 'list',
    freeLimit: 1000,
    period: 'day',
    source: 'https://developers.cloudflare.com/kv/platform/pricing/',
    checked: '2026-12-01',
  },
];

/** The metric ids of METRICS, in table order. */
export const METRIC_IDS: readonly string[] = METRICS.map((m) => m.id);

/** One metric with the limit that applies to one account. */
export interface AccountLimit {
  metric: MetricRow;
  limit: number;
  /** True when the account's override sets the limit. */
  overridden: boolean;
}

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

/**
 * The limits of an account: every metric at its Free plan limit or the account's override. A
 * paid account gets only its overridden metrics, so a paid account without overrides gets [].
 */
export function limitsFor(account: Pick<Account, 'plan' | 'limits'>): AccountLimit[] {
  const overrides = parseOverrides(account.limits);
  return METRICS.filter((metric) => account.plan === 'free' || overrides[metric.id] !== undefined).map((metric) => {
    const override = overrides[metric.id];
    return { metric, limit: override ?? metric.freeLimit, overridden: override !== undefined };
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
