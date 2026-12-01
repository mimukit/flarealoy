// Node-only adapter: the UsageApi with `fetch` to the Cloudflare GraphQL endpoint. One read is one
// POST of the usage query with the account's read token. The `X-Rate-Limit-Type: account-based`
// header asks Cloudflare to count the request against the account's GraphQL rate limit. An error
// message never holds the token.
import { UsageError, type UsageApi, type UsageRequest, type UsageReading } from '../core/api.js';
import { GRAPHQL_URL, parseUsage, usageQuery } from '../core/query.js';

export type Fetch = typeof globalThis.fetch;

/** The time limit of one GraphQL request, so a hung endpoint cannot hold a job. */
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

/** The UsageApi on the GraphQL endpoint. `fetch` is the global fetch by default; tests pass a fake one. */
export function fetchUsageApi(fetch: Fetch = globalThis.fetch): UsageApi {
  return {
    async read(request: UsageRequest, signal?: AbortSignal): Promise<UsageReading> {
      const { token, ...read } = request;
      const timeout = AbortSignal.timeout(USAGE_TIMEOUT_MS);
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
          signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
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
    },
  };
}
