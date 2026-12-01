// Phase 2 (#24): the Node UsageApi adapter. A fake fetch stands in for the Cloudflare GraphQL
// endpoint, so no test opens a connection.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../../src/modules/usage/core/api.js';
import { METRICS } from '../../src/modules/usage/core/limits.js';
import { GRAPHQL_URL, usageQuery } from '../../src/modules/usage/core/query.js';
import { fetchUsageApi } from '../../src/modules/usage/node/api.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-token-value';
const REQUEST = { accountId: ACCOUNT, token: TOKEN, metrics: METRICS, day: '2026-12-01', until: new Date('2026-12-01T10:57:31.456Z') };

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/** A fake fetch that records each call and answers with one body and status. */
function answer(body: string, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

describe('fetchUsageApi', () => {
  it('posts the query with the bearer token and the account-based rate limit header', async () => {
    const fake = answer(fixture('normal.json'));
    const reading = await fetchUsageApi(fake.fetch).read(REQUEST);
    expect(reading.metrics).toEqual([
      { metric: 'hyperdrive.queries', used: 91204, last60: 300 },
      ...['workers.requests', 'kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists'].map((metric) => ({ metric, used: 0, last60: 0 })),
    ]);
    expect(reading.dataUntil).toBe('2026-12-01T10:54:00Z');
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(GRAPHQL_URL);
    expect(call.init.method).toBe('POST');
    expect(call.init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'X-Rate-Limit-Type': 'account-based',
    });
    const { token: _, ...read } = REQUEST;
    expect(JSON.parse(String(call.init.body))).toEqual(usageQuery(read));
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('passes the caller signal on: an aborted signal reaches fetch', async () => {
    const fake = answer(fixture('normal.json'));
    const controller = new AbortController();
    controller.abort();
    await fetchUsageApi(fake.fetch).read(REQUEST, controller.signal);
    expect(fake.calls[0]!.init.signal?.aborted).toBe(true);
  });

  it('turns a GraphQL errors array into a UsageError', async () => {
    const fake = answer(fixture('graphql-error.json'));
    await expect(fetchUsageApi(fake.fetch).read(REQUEST)).rejects.toThrow(new UsageError('GraphQL: not authorized for that account'));
  });

  it('names the HTTP status, and the first error message when the body has one', async () => {
    const withMessage = answer(JSON.stringify({ errors: [{ message: 'rate limited' }] }), 429);
    await expect(fetchUsageApi(withMessage.fetch).read(REQUEST)).rejects.toThrow(new UsageError('Cloudflare GraphQL answered HTTP 429: rate limited'));
    const plain = answer('<html>bad gateway</html>', 502);
    await expect(fetchUsageApi(plain.fetch).read(REQUEST)).rejects.toThrow(new UsageError('Cloudflare GraphQL answered HTTP 502'));
  });

  it('turns a body that is not JSON into a UsageError', async () => {
    const fake = answer('not json');
    await expect(fetchUsageApi(fake.fetch).read(REQUEST)).rejects.toThrow(new UsageError('unexpected GraphQL response: not JSON'));
  });

  it('names the cause of a fetch failure, and never the token', async () => {
    const fetch = (async () => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.cloudflare.com') });
    }) as typeof globalThis.fetch;
    const error = await fetchUsageApi(fetch).read(REQUEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toBe('the request to api.cloudflare.com failed: fetch failed (getaddrinfo ENOTFOUND api.cloudflare.com)');
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('names the time limit when the request times out', async () => {
    const fetch = (async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as typeof globalThis.fetch;
    await expect(fetchUsageApi(fetch).read(REQUEST)).rejects.toThrow(new UsageError('the request to api.cloudflare.com failed: no answer within 30000 ms'));
  });
});
