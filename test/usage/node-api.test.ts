// Phase 2 (#24): the Node UsageApi adapter. A fake fetch stands in for the Cloudflare GraphQL
// endpoint, so no test opens a connection. Plan 0008 phase 4: one request for each product.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../../src/modules/usage/core/api.js';
import { METRICS } from '../../src/modules/usage/core/limits.js';
import { GRAPHQL_URL, productGroups, usageQuery } from '../../src/modules/usage/core/query.js';
import { fetchUsageApi } from '../../src/modules/usage/node/api.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-token-value';
// The six Hyperdrive, Workers and KV metrics with a Free limit (the older fixtures hold these six).
const REQUEST = { accountId: ACCOUNT, token: TOKEN, metrics: METRICS.slice(0, 6), day: '2026-12-01', until: new Date('2026-12-01T10:57:31.456Z') };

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
    expect(reading).not.toHaveProperty('errors');
    // One request for each product: Hyperdrive, Workers and KV.
    expect(fake.calls).toHaveLength(3);
    const { token: _, ...read } = REQUEST;
    productGroups(REQUEST.metrics).forEach((group, i) => {
      const call = fake.calls[i]!;
      expect(call.url).toBe(GRAPHQL_URL);
      expect(call.init.method).toBe('POST');
      expect(call.init.headers).toEqual({
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        'X-Rate-Limit-Type': 'account-based',
      });
      expect(JSON.parse(String(call.init.body))).toEqual(usageQuery({ ...read, metrics: group.metrics }));
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    });
  });

  it('reads every metric of a paid account in six requests, and keeps the other products when the D1 request fails', async () => {
    const queries: string[] = [];
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      queries.push(query);
      const respond = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
      if (query.includes('d1AnalyticsAdaptiveGroups')) return respond(JSON.stringify({ errors: [{ message: 'internal error' }] }), 500);
      if (query.includes('durableObjects')) return respond(fixture('durable-objects.json'));
      if (query.includes('queueMessageOperations')) return respond(fixture('queues.json'));
      return respond(fixture('paid-period.json'));
    }) as typeof globalThis.fetch;
    const paid = { accountId: ACCOUNT, token: TOKEN, metrics: METRICS, day: '2026-12-05', until: new Date('2026-12-05T10:57:31Z'), period: '2026-11-23T00:00:00Z' };
    const reading = await fetchUsageApi(fetch).read(paid);
    expect(queries).toHaveLength(6);
    expect(reading.errors).toEqual(['D1: Cloudflare GraphQL answered HTTP 500: internal error']);
    expect(reading.metrics.map((m) => m.metric)).toEqual(METRICS.map((m) => m.id).filter((id) => !id.startsWith('d1.')));
    expect(reading.metrics.find((m) => m.metric === 'do.duration')).toEqual({ metric: 'do.duration', used: 1235, last60: 16, periodUsed: 401_234 });
    expect(reading.metrics.find((m) => m.metric === 'queues.operations')).toEqual({ metric: 'queues.operations', used: 7100, last60: 60, periodUsed: 9263 });
    // The newest minute of the products that worked.
    expect(reading.dataUntil).toBe('2026-12-05T10:55:00Z');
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

describe('fetchUsageApi readPlan', () => {
  const PLAN_REQUEST = { accountId: ACCOUNT, token: TOKEN };
  const subscriptions = (name: string): string => readFileSync(new URL(`../core/fixtures/${name}`, import.meta.url), 'utf8');

  it('sends a GET to the subscriptions of the account with the bearer token, and parses the answer', async () => {
    const fake = answer(subscriptions('subscriptions-workers-paid.json'));
    expect(await fetchUsageApi(fake.fetch).readPlan(PLAN_REQUEST)).toEqual({ detection: { plan: 'paid', periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' } });
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/subscriptions`);
    expect(call.init.method).toBe('GET');
    expect(call.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('turns a 403 into an error result with the status and the first error message', async () => {
    const fake = answer(subscriptions('subscriptions-403.json'), 403);
    expect(await fetchUsageApi(fake.fetch).readPlan(PLAN_REQUEST)).toEqual({ error: 'Cloudflare subscriptions answered HTTP 403: Unauthorized to access requested resource' });
    const plain = answer('<html>bad gateway</html>', 502);
    expect(await fetchUsageApi(plain.fetch).readPlan(PLAN_REQUEST)).toEqual({ error: 'Cloudflare subscriptions answered HTTP 502' });
  });

  it('turns a network error or a body that is not JSON into an error result, never naming the token', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.cloudflare.com') });
    }) as typeof globalThis.fetch;
    const result = await fetchUsageApi(down).readPlan(PLAN_REQUEST);
    expect(result).toEqual({ error: 'the request to api.cloudflare.com failed: fetch failed (getaddrinfo ENOTFOUND api.cloudflare.com)' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(await fetchUsageApi(answer('not json').fetch).readPlan(PLAN_REQUEST)).toEqual({ error: 'unexpected subscriptions response: not JSON' });
  });
});
