// Node-only adapter: the UsageApi with `fetch` to the Cloudflare GraphQL endpoint. One read is one
// POST of the usage query for each product (productGroups), one after the other, with the
// account's read token; mergeReadings joins the answers, and a failed product goes to `errors`. The `X-Rate-Limit-Type: account-based`
// header asks Cloudflare to count the request against the account's GraphQL rate limit. A plan
// read is one GET of the account's subscriptions with the same token. An error message never
// holds the token.
import { parseSubscriptions, subscriptionsUrl, type PlanRead } from '../../../core/plan-detect.js';
import { UsageError, type PlanRequest, type UsageApi, type UsageRequest, type UsageReading } from '../core/api.js';
import { GRAPHQL_URL, mergeReadings, parseUsage, productGroups, usageQuery, type ProductResult } from '../core/query.js';

export type Fetch = typeof globalThis.fetch;

/** The time limit of one GraphQL or subscriptions request, so a hung endpoint cannot hold a job. */
export const USAGE_TIMEOUT_MS = 30_000;

const HOST = new URL(GRAPHQL_URL).host;

/**
 * The reason a request failed: the error message, the cause message when fetch wraps one (such as
 * `fetch failed` with `getaddrinfo ENOTFOUND`), or the time limit when it ran out.
 */
function failure(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return `no answer within ${USAGE_TIMEOUT_MS} ms`;
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const causeText = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return causeText === undefined || causeText === '' || causeText === error.message ? error.message : `${error.message} (${causeText})`;
}

/** The first `errors[].message` of a JSON error body, or undefined. */
function firstError(text: string): string | undefined {
  try {
    const json: unknown = JSON.parse(text);
    const errors = typeof json === 'object' && json !== null ? (json as { errors?: unknown }).errors : undefined;
    const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
    const message = typeof first === 'object' && first !== null ? (first as { message?: unknown }).message : undefined;
    return typeof message === 'string' && message !== '' ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The time limit, joined with the caller's signal when there is one. */
function timeoutSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(USAGE_TIMEOUT_MS);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

/** The UsageApi on the GraphQL endpoint. `fetch` is the global fetch by default; tests pass a fake one. */
export function fetchUsageApi(fetch: Fetch = globalThis.fetch): UsageApi {
  /** One POST of the usage query of `read.metrics`; throws UsageError when it fails. */
  async function readOne(token: string, read: Omit<UsageRequest, 'token'>, signal: AbortSignal | undefined): Promise<UsageReading> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(GRAPHQL_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Rate-Limit-Type': 'account-based',
        },
        body: JSON.stringify(usageQuery(read)),
        signal: timeoutSignal(signal),
      });
      text = await response.text();
    } catch (error) {
      throw new UsageError(`the request to ${HOST} failed: ${failure(error)}`);
    }
    if (!response.ok) {
      const message = firstError(text);
      throw new UsageError(`Cloudflare GraphQL answered HTTP ${response.status}${message === undefined ? '' : `: ${message}`}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new UsageError('unexpected GraphQL response: not JSON');
    }
    return parseUsage(json, read);
  }

  return {
    async read(request: UsageRequest, signal?: AbortSignal): Promise<UsageReading> {
      const { token, ...read } = request;
      const results: ProductResult[] = [];
      for (const { product, metrics } of productGroups(read.metrics)) {
        try {
          results.push({ product, reading: await readOne(token, { ...read, metrics }, signal) });
        } catch (error) {
          // A stopped run reads no other product.
          if (signal?.aborted === true || !(error instanceof UsageError)) throw error;
          results.push({ product, error: error.message });
        }
      }
      return mergeReadings(read, results);
    },

    async readPlan(request: PlanRequest, signal?: AbortSignal): Promise<PlanRead> {
      let response: Response;
      let text: string;
      try {
        response = await fetch(subscriptionsUrl(request.accountId), { method: 'GET', headers: { Authorization: `Bearer ${request.token}` }, signal: timeoutSignal(signal) });
        text = await response.text();
      } catch (error) {
        return { error: `the request to ${HOST} failed: ${failure(error)}` };
      }
      if (!response.ok) {
        const message = firstError(text);
        return { error: `Cloudflare subscriptions answered HTTP ${response.status}${message === undefined ? '' : `: ${message}`}` };
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { error: 'unexpected subscriptions response: not JSON' };
      }
      return parseSubscriptions(json);
    },
  };
}
