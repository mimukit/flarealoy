// UsageApi: the only door from the usage core to Cloudflare. The Node adapter
// (src/modules/usage/node/api.ts) implements it with `fetch` to the GraphQL endpoint; tests
// implement it in memory.
// Core module: no Node-only API here, so a Worker can run it.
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
}

/** One read of one account for one UTC day, up to `until`. */
export interface UsageReading {
  accountId: string;
  /** The UTC day, as YYYY-MM-DD. */
  day: string;
  /** ISO time: the newest minute in the response, else the request's `until`. */
  dataUntil: string;
  metrics: MetricReading[];
}

/** One read: the metrics of one account for one UTC day, up to `until`. */
export interface UsageRequest {
  accountId: string;
  token: string;
  metrics: readonly MetricRow[];
  day: string;
  until: Date;
}

export interface UsageApi {
  /** Reads the usage; throws UsageError when Cloudflare gives no usable answer. */
  read(request: UsageRequest, signal?: AbortSignal): Promise<UsageReading>;
}
