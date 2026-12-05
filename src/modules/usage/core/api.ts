// UsageApi: the only door from the usage core to Cloudflare. The Node adapter
// (src/modules/usage/node/api.ts) implements it with `fetch` to the GraphQL endpoint; tests
// implement it in memory.
// Core module: no Node-only API here, so a Worker can run it.
import type { PlanRead } from '../../../core/plan-detect.js';
import type { MetricId, MetricRow } from './limits.js';

/** A usage read that failed: a GraphQL error, a missing account, or a bad response. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** One metric of one read. */
export interface MetricReading {
  metric: MetricId;
  /** The total of the day up to `dataUntil`. */
  used: number;
  /** The count of the 60 minutes up to `dataUntil`. */
  last60: number;
  /** The total from the request's `period` up to `dataUntil`; only in a read with a period. */
  periodUsed?: number;
}

/** One read of one account for one UTC day, up to `until`. */
export interface UsageReading {
  accountId: string;
  /** The UTC day, as YYYY-MM-DD. */
  day: string;
  /** ISO time: the newest minute in the response, else the request's `until`. */
  dataUntil: string;
  metrics: MetricReading[];
  /**
   * The product requests that failed, as `<product>: <message>`, such as `D1: Cloudflare GraphQL
   * answered HTTP 500`; their metrics are missing from `metrics`. Absent when every request worked.
   */
  errors?: string[];
}

/** One read: the metrics of one account for one UTC day, up to `until`. */
export interface UsageRequest {
  accountId: string;
  token: string;
  metrics: readonly MetricRow[];
  day: string;
  until: Date;
  /** A paid account: the ISO start of the period total (AccountLimit.readFrom), at most 32 days before `until`. */
  period?: string;
}

/** One plan read: the subscriptions of one account. */
export interface PlanRequest {
  accountId: string;
  token: string;
}

export interface UsageApi {
  /**
   * Reads the usage, one GraphQL request for each product. A product request that fails goes to
   * the reading's `errors`; throws UsageError when every request fails.
   */
  read(request: UsageRequest, signal?: AbortSignal): Promise<UsageReading>;
  /**
   * Reads the plan from the account's subscriptions. A failed read (an HTTP error such as 403, a
   * network error, an answer that does not parse) is an error result, not a throw.
   */
  readPlan(request: PlanRequest, signal?: AbortSignal): Promise<PlanRead>;
}
