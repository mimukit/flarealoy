// Phase 4 (#24): the usage.check job. Every test uses a fake clock, a fake UsageApi (or the Node
// UsageApi on a fake fetch), the fake notifier and an in-memory database: no test reaches
// Cloudflare, an ntfy server or a push monitor.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/core/scheduler.js';
import type { UsageApi, UsageReading, UsageRequest } from '../../src/modules/usage/core/api.js';
import { usageErrorKey, usageKey, usageOkKey } from '../../src/modules/usage/core/evaluate.js';
import { sqliteSampleStore } from '../../src/modules/usage/node/samples-store.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { sqliteAlertLog } from '../../src/node/alert-log.js';
import { registeredJobs } from '../../src/node/jobs.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import { fakeFetch, fakeNotifier, type FakeNotifier } from '../core/fake-notifier.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const METRIC = 'hyperdrive.queries';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const HEARTBEAT = 'https://status.example.com/api/push/secret-push-token?status=up';

/** One metric of one fake read: the day total and the count of the last 60 minutes. */
interface FakeUsage {
  used: number;
  last60?: number;
}

/**
 * A fake UsageApi: it records each request and answers `usage` for METRIC and 0 for the other
 * metrics, or throws `fail`.
 */
class FakeUsageApi implements UsageApi {
  requests: UsageRequest[] = [];
  usage: (request: UsageRequest) => FakeUsage = () => ({ used: 0 });
  fail = new Map<string, Error>();

  async read(request: UsageRequest): Promise<UsageReading> {
    this.requests.push(request);
    const error = this.fail.get(request.accountId);
    if (error !== undefined) throw error;
    const { used, last60 = 0 } = this.usage(request);
    return { accountId: request.accountId, day: request.day, dataUntil: request.until.toISOString(), metrics: request.metrics.map((m) => (m.id === METRIC ? { metric: m.id, used, last60 } : { metric: m.id, used: 0, last60: 0 })) };
  }
}

let db: DatabaseSync;
let api: FakeUsageApi;
let notifier: FakeNotifier;
let now: Date;

const env = { CLOUDFLARE_API_TOKEN: 'test-token', FLAREALOY_HEARTBEAT_INTERVAL: 'off', FLAREALOY_SECURITY_DIFF_INTERVAL: 'off' };

interface JobOptions {
  env?: Record<string, string>;
  notifier?: FakeNotifier | null;
  fetch?: typeof globalThis.fetch;
  usageApi?: UsageApi | null;
}

/** The registered usage.check job on the test database, with the fakes. */
function checkJob(options: JobOptions = {}): Job {
  const deps = {
    now: () => now,
    ...(options.usageApi === null ? {} : { usageApi: options.usageApi ?? api }),
    ...(options.notifier === null ? {} : { notifier: options.notifier ?? notifier }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };
  const job = registeredJobs({ env: { ...env, ...options.env }, db, deps }).find((j) => j.name === 'usage.check');
  if (job === undefined) throw new Error('no usage.check job');
  return job;
}

const runJob = (job = checkJob()) => job.run(new AbortController().signal);

function addAccount(accountId: string, label: string, plan: 'free' | 'paid' = 'free', limits?: string) {
  accountStore(db).add({ accountId, label, plan, tokenEnv: null });
  if (limits !== undefined) accountStore(db).set(accountId, { limits });
}

interface SampleRow {
  account_id: string;
  day: string;
  sampled_at: string;
  data_until: string;
  used: number;
  limit_value: number;
}

/** The samples of METRIC; the other metrics of a free account have their own test. */
const samples = () =>
  db.prepare('SELECT account_id, day, sampled_at, data_until, used, limit_value FROM usage_samples WHERE metric = ? ORDER BY id').all(METRIC) as unknown as SampleRow[];
const titles = () => notifier.sent.map((m) => `${m.severity} ${m.title}`);
const keys = (prefix: string) => sqliteAlertLog(db).keys(prefix);

beforeEach(() => {
  db = openDatabase(MEMORY);
  api = new FakeUsageApi();
  notifier = fakeNotifier();
  now = new Date('2026-11-24T08:00:00.000Z');
});
afterEach(() => db.close());

describe('the usage.check job alerts', () => {
  it('sends one alert per level per day, none again the same day, and new ones the next UTC day', async () => {
    addAccount(A, 'Main');
    let used = 50_000;
    api.usage = () => ({ used });
    await runJob();
    expect(notifier.sent).toEqual([]);

    used = 71_000;
    await runJob();
    await runJob();
    expect(titles()).toEqual(['info Main: Hyperdrive queries at 71%']);
    expect(notifier.sent[0]?.dedupeKey).toBe(usageKey(A, METRIC, '2026-11-24', '70'));

    used = 92_000;
    await runJob();
    used = 95_000;
    await runJob();
    expect(titles()).toEqual(['info Main: Hyperdrive queries at 71%', 'warning Main: Hyperdrive queries at 92%']);

    used = 100_100;
    await runJob();
    await runJob();
    expect(titles().slice(2)).toEqual(['critical Main: Hyperdrive queries at the limit']);
    expect(notifier.sent[2]?.body).toContain('Cloudflare blocks Hyperdrive queries on Main until 00:00 UTC');

    // The reset at 00:00 UTC sends nothing; the next day's levels alert again.
    now = new Date('2026-11-25T00:15:00.000Z');
    used = 1_000;
    await runJob();
    expect(notifier.sent).toHaveLength(3);
    now = new Date('2026-11-25T15:00:00.000Z');
    used = 72_000;
    await runJob();
    expect(titles().slice(3)).toEqual(['info Main: Hyperdrive queries at 72%']);
    expect(notifier.sent[3]?.dedupeKey).toBe(usageKey(A, METRIC, '2026-11-25', '70'));
  });

  it('sends one message with the highest level when several are due, and records every due key', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-11-24T14:00:00.000Z');
    api.usage = () => ({ used: 91_204, last60: 2_000 });
    await runJob();
    expect(titles()).toEqual(['warning Main: Hyperdrive queries at 91%']);
    expect(notifier.sent[0]?.body).toBe(
      'Hyperdrive queries 91% (91,204 / 100,000) on Main, projected 111,204 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 0m.',
    );
    const prefix = `usage:${A}:${METRIC}:2026-11-24:`;
    expect(keys(prefix).sort()).toEqual([`${prefix}70`, `${prefix}90`, `${prefix}projection`]);

    // No lower level goes out later that day.
    await runJob();
    expect(notifier.sent).toHaveLength(1);
  });

  it('sends the projection alert from 25% of the limit', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-11-24T06:00:00.000Z');
    api.usage = () => ({ used: 24_000, last60: 10_000 });
    await runJob();
    expect(notifier.sent).toEqual([]);
    api.usage = () => ({ used: 26_000, last60: 10_000 });
    await runJob();
    expect(titles()).toEqual(['warning Main: Hyperdrive queries projected over the limit']);
  });

  it('sends the error alert once, then the recovery alert and releases the error key', async () => {
    addAccount(A, 'Main');
    api.fail.set(A, new Error('GraphQL: not authorized'));
    await expect(runJob()).rejects.toThrow(`Main (${A}): GraphQL: not authorized`);
    await expect(runJob()).rejects.toThrow('GraphQL: not authorized');
    expect(titles()).toEqual(['warning Main: usage reads fail']);
    expect(notifier.sent[0]?.body).toBe(`flarealoy could not read the usage of Main (${A}): GraphQL: not authorized`);
    expect(keys(usageErrorKey(A))).toEqual([usageErrorKey(A)]);

    api.fail.clear();
    await runJob();
    await runJob();
    expect(titles()).toEqual(['warning Main: usage reads fail', 'info Main: usage reads work again']);
    expect(keys(usageErrorKey(A))).toEqual([]);
    expect(keys(usageOkKey(A))).toEqual([usageOkKey(A)]);

    // A new failure is a new episode: it alerts again and releases the recovery key.
    api.fail.set(A, new Error('GraphQL: not authorized'));
    await expect(runJob()).rejects.toThrow();
    expect(titles().slice(2)).toEqual(['warning Main: usage reads fail']);
    expect(keys(usageOkKey(A))).toEqual([]);
  });

  it('sends no recovery alert for an account that never failed', async () => {
    addAccount(A, 'Main');
    await runJob();
    expect(notifier.sent).toEqual([]);
  });

  it('treats a missing token as a failed read', async () => {
    addAccount(A, 'Main');
    await expect(runJob(checkJob({ env: { CLOUDFLARE_API_TOKEN: '' } }))).rejects.toThrow(`Main (${A}): CLOUDFLARE_API_TOKEN is not set`);
    expect(api.requests).toEqual([]);
    expect(titles()).toEqual(['warning Main: usage reads fail']);
  });

  it('reads the other accounts after a failed one, and fails the run after their samples are written', async () => {
    addAccount(A, 'Main');
    addAccount(B, 'Side project');
    api.fail.set(A, new Error('GraphQL: not authorized'));
    api.usage = () => ({ used: 80_000 });
    await expect(runJob()).rejects.toThrow(`Main (${A}): GraphQL: not authorized`);
    expect(samples().map((s) => s.account_id)).toEqual([B]);
    expect(titles()).toEqual(['warning Main: usage reads fail', 'info Side project: Hyperdrive queries at 80%']);
  });

  it('fails the run when an alert is due and no channel is set, and keeps the samples', async () => {
    addAccount(A, 'Main');
    api.usage = () => ({ used: 75_000 });
    await expect(runJob(checkJob({ notifier: null }))).rejects.toThrow(`Main (${A}): hyperdrive.queries 70 alert not sent: `);
    expect(samples()).toHaveLength(1);
    expect(keys('usage:')).toEqual([]);

    // With nothing due, a missing channel is no failure.
    api.usage = () => ({ used: 10 });
    now = new Date('2026-11-25T08:00:00.000Z');
    await runJob(checkJob({ notifier: null }));
  });

  it('fails the run when an alert cannot go out, keeps the samples, and sends it at the next run', async () => {
    addAccount(A, 'Main');
    api.usage = () => ({ used: 75_000 });
    notifier.failWith = new Error('ntfy answered HTTP 500');
    await expect(runJob()).rejects.toThrow(`Main (${A}): hyperdrive.queries 70 alert not sent: ntfy answered HTTP 500`);
    expect(samples()).toHaveLength(1);
    delete notifier.failWith;
    await runJob();
    expect(titles()).toEqual(['info Main: Hyperdrive queries at 75%']);
  });
});

describe('the usage.check job reads and samples', () => {
  it('writes one sample per metric with the read time, the data time, the total and the limit', async () => {
    addAccount(A, 'Main', 'free', '{"hyperdrive.queries":200000}');
    api.usage = () => ({ used: 1_234 });
    await runJob();
    expect(samples()).toEqual([{ account_id: A, day: '2026-11-24', sampled_at: '2026-11-24T08:00:00.000Z', data_until: '2026-11-24T08:00:00.000Z', used: 1_234, limit_value: 200_000 }]);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({ accountId: A, token: 'test-token', day: '2026-11-24', until: now });
  });

  it('reads the six metrics of a free account in one request and writes one sample for each', async () => {
    addAccount(A, 'Main');
    await runJob();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.metrics.map((m) => m.id)).toEqual(['hyperdrive.queries', 'workers.requests', 'kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists']);
    const rows = db.prepare('SELECT metric, limit_value FROM usage_samples ORDER BY id').all() as unknown as { metric: string; limit_value: number }[];
    expect(rows.map((r) => [r.metric, r.limit_value])).toEqual([
      ['hyperdrive.queries', 100_000],
      ['workers.requests', 100_000],
      ['kv.reads', 100_000],
      ['kv.writes', 1_000],
      ['kv.deletes', 1_000],
      ['kv.lists', 1_000],
    ]);
  });

  it('reads nothing for a paid account without overrides, and the overridden metrics of a paid one', async () => {
    addAccount(A, 'Main', 'paid');
    addAccount(B, 'Side project', 'paid', '{"hyperdrive.queries":500000}');
    await runJob();
    expect(api.requests.map((r) => r.accountId)).toEqual([B]);
    expect(samples().map((s) => [s.account_id, s.limit_value])).toEqual([[B, 500_000]]);
  });

  it('stores data_until as the newest minute of the GraphQL response', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-12-01T10:57:31Z');
    const fixture = readFileSync(new URL('./fixtures/normal.json', import.meta.url), 'utf8');
    const fetch = (async () => new Response(fixture, { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof globalThis.fetch;
    await runJob(checkJob({ usageApi: null, fetch }));
    expect(samples()).toEqual([{ account_id: A, day: '2026-12-01', sampled_at: '2026-12-01T10:57:31.000Z', data_until: '2026-12-01T10:54:00Z', used: 91_204, limit_value: 100_000 }]);
    expect(titles()).toEqual(['warning Main: Hyperdrive queries at 91%']);
  });

  it('stores the closing sample of the previous day in the first run after 00:00 UTC', async () => {
    addAccount(A, 'Main');
    api.usage = (request) => ({ used: request.day === '2026-11-24' ? (request.until.getTime() === Date.parse('2026-11-25T00:00:00Z') ? 116_163 : 115_000) : 300 });
    now = new Date('2026-11-24T23:50:00.000Z');
    await runJob();
    now = new Date('2026-11-25T00:05:00.000Z');
    await runJob();
    expect(api.requests.slice(1, 3).map((r) => [r.day, r.until.toISOString()])).toEqual([
      ['2026-11-24', '2026-11-25T00:00:00.000Z'],
      ['2026-11-25', '2026-11-25T00:05:00.000Z'],
    ]);
    expect(samples().map((s) => [s.day, s.sampled_at, s.data_until, s.used])).toEqual([
      ['2026-11-24', '2026-11-24T23:50:00.000Z', '2026-11-24T23:50:00.000Z', 115_000],
      ['2026-11-24', '2026-11-25T00:05:00.000Z', '2026-11-25T00:00:00.000Z', 116_163],
      ['2026-11-25', '2026-11-25T00:05:00.000Z', '2026-11-25T00:05:00.000Z', 300],
    ]);

    // The second run of the day, and a run after a missed day, get no closing read.
    now = new Date('2026-11-25T00:20:00.000Z');
    await runJob();
    now = new Date('2026-11-27T00:05:00.000Z');
    await runJob();
    expect(api.requests.slice(3).map((r) => r.day)).toEqual(['2026-11-25', '2026-11-27']);
  });

  it('sends no alert from the closing read', async () => {
    addAccount(A, 'Main');
    // The last 10 minutes of the day pass the limit; the alert would come after the reset.
    const closing = Date.parse('2026-11-25T00:00:00Z');
    api.usage = (request) => ({ used: request.until.getTime() === closing ? 100_500 : request.day === '2026-11-24' ? 60_000 : 10 });
    now = new Date('2026-11-24T23:50:00.000Z');
    await runJob();
    now = new Date('2026-11-25T00:05:00.000Z');
    await runJob();
    expect(samples().map((s) => s.used)).toEqual([60_000, 100_500, 10]);
    expect(notifier.sent).toEqual([]);
  });

  it('deletes the samples older than the retention, 90 days by default', async () => {
    addAccount(A, 'Main');
    const store = sqliteSampleStore(db);
    const old = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
    for (const days of [91, 89]) store.add({ accountId: A, metric: METRIC, day: old(days).slice(0, 10), sampledAt: old(days), dataUntil: old(days), used: 1, limitValue: 100_000 });
    await runJob();
    expect(samples().map((s) => s.sampled_at)).toEqual([old(89), now.toISOString()]);

    await runJob(checkJob({ env: { FLAREALOY_USAGE_RETENTION: '30d' } }));
    expect(samples().map((s) => s.sampled_at)).toEqual([now.toISOString(), now.toISOString()]);
  });
});

describe('the usage.check heartbeat', () => {
  it('sends one GET to FLAREALOY_USAGE_HEARTBEAT_URL after a successful run', async () => {
    addAccount(A, 'Main');
    const push = fakeFetch();
    await runJob(checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: HEARTBEAT }, fetch: push.fetch }));
    expect(push.calls.map((c) => [c.url, c.init.method ?? 'GET'])).toEqual([[HEARTBEAT, 'GET']]);
    expect(push.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends nothing after a failed run, or when the variable is not set', async () => {
    addAccount(A, 'Main');
    const push = fakeFetch();
    api.fail.set(A, new Error('GraphQL: not authorized'));
    await expect(runJob(checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: HEARTBEAT }, fetch: push.fetch }))).rejects.toThrow();
    api.fail.clear();
    await runJob(checkJob({ fetch: push.fetch }));
    expect(push.calls).toEqual([]);
  });

  it('fails the run when the heartbeat fails, naming the host only', async () => {
    addAccount(A, 'Main');
    const push = fakeFetch(500);
    const error = await runJob(checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: HEARTBEAT }, fetch: push.fetch })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('the heartbeat GET to status.example.com answered HTTP 500');
    expect(samples()).toHaveLength(1);

    const down = (async () => {
      throw new TypeError(`fetch failed for ${HEARTBEAT}`);
    }) as typeof globalThis.fetch;
    const second = await runJob(checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: HEARTBEAT }, fetch: down })).catch((e: unknown) => e);
    expect((second as Error).message).toMatch(/^the heartbeat GET to status\.example\.com failed: /);
    expect((second as Error).message).not.toContain('secret-push-token');
  });

  it('refuses a FLAREALOY_USAGE_HEARTBEAT_URL that is not an http URL, without printing it', () => {
    expect(() => checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: 'secret-push-token' } })).toThrow('FLAREALOY_USAGE_HEARTBEAT_URL must be an http or https URL');
    expect(() => checkJob({ env: { FLAREALOY_USAGE_HEARTBEAT_URL: 'secret-push-token' } })).not.toThrow('secret-push-token');
  });
});

describe('the usage.check variables', () => {
  const names = (extra: Record<string, string>) => registeredJobs({ env: { ...env, ...extra }, db }).map((j) => [j.name, j.intervalMs]);

  it('runs every 15m by default, at FLAREALOY_USAGE_CHECK_INTERVAL, and not at off', () => {
    expect(names({})).toEqual([['usage.check', 15 * MIN]]);
    expect(names({ FLAREALOY_USAGE_CHECK_INTERVAL: '5m' })).toEqual([['usage.check', 5 * MIN]]);
    expect(names({ FLAREALOY_USAGE_CHECK_INTERVAL: 'off' })).toEqual([]);
    expect(() => names({ FLAREALOY_USAGE_CHECK_INTERVAL: 'often' })).toThrow(
      'FLAREALOY_USAGE_CHECK_INTERVAL must be a positive interval such as 15m, 24h or 1d, or off; got: often',
    );
  });

  it('refuses off and a bad value for FLAREALOY_USAGE_RETENTION', () => {
    expect(() => names({ FLAREALOY_USAGE_RETENTION: 'off' })).toThrow('FLAREALOY_USAGE_RETENTION must be a period such as 30d or 90d; got: off');
    expect(() => names({ FLAREALOY_USAGE_RETENTION: 'forever' })).toThrow('FLAREALOY_USAGE_RETENTION must be a positive interval such as 15m, 24h or 1d, or off; got: forever');
    expect(names({ FLAREALOY_USAGE_RETENTION: '30d' })).toEqual([['usage.check', 15 * MIN]]);
  });

  it('checks the retention even when the job is off', () => {
    expect(() => names({ FLAREALOY_USAGE_CHECK_INTERVAL: 'off', FLAREALOY_USAGE_RETENTION: 'forever' })).toThrow('FLAREALOY_USAGE_RETENTION');
  });
});
