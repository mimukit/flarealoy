// Phase 4 (#24): the usage.check job. Every test uses a fake clock, a fake UsageApi (or the Node
// UsageApi on a fake fetch), the fake notifier and an in-memory database: no test reaches
// Cloudflare, an ntfy server or a push monitor. Plan 0008 phase 4: the D1, Durable Objects and
// Queues metrics, the storage gauges, and one request for each product.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/core/scheduler.js';
import type { PlanRead } from '../../src/core/plan-detect.js';
import type { MetricReading, PlanRequest, UsageApi, UsageReading, UsageRequest } from '../../src/modules/usage/core/api.js';
import type { MetricId } from '../../src/modules/usage/core/limits.js';
import { planErrorKey, planKey, usageErrorKey, usageKey, usageOkKey } from '../../src/modules/usage/core/evaluate.js';
import { fetchUsageApi } from '../../src/modules/usage/node/api.js';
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
/** The metrics of Hyperdrive, Workers and KV; the older tests check these only. */
const OLDER = ['hyperdrive.queries', 'workers.requests', 'kv.reads', 'kv.writes', 'kv.deletes', 'kv.lists', 'workers.cpu'];
const NEW_METRICS = ['d1.rows_read', 'd1.rows_written', 'd1.storage', 'do.requests', 'do.duration', 'do.rows_read', 'do.rows_written', 'do.storage', 'queues.operations'];
/** The metrics of a free account: every one with a Free limit (workers.cpu has none). */
const FREE_METRICS = [...OLDER.filter((m) => m !== 'workers.cpu'), ...NEW_METRICS];
const PAID_METRICS = [...OLDER, ...NEW_METRICS];
const GB = 1_000_000_000;

/**
 * One metric of one fake read: the day total, the count of the last 60 minutes and, in a read with
 * a period, the period total. `metric` is the metric that gets them (default METRIC).
 */
interface FakeUsage {
  used: number;
  last60?: number;
  periodUsed?: number;
  metric?: MetricId;
}

/** A recorded subscriptions answer: the fixture file and the HTTP status. */
interface RecordedPlan {
  fixture: string;
  status?: number;
  /** Replaces the state of the workers_paid subscription in the fixture. */
  state?: string;
  /** Replaces the billing period of the workers_paid subscription in the fixture. */
  period?: { start: string; end: string };
}

const FREE_ONLY: RecordedPlan = { fixture: 'subscriptions-free.json' };

/** The answer of the Node adapter to a recorded subscriptions response. */
async function recordedPlan(request: PlanRequest, recorded: RecordedPlan): Promise<PlanRead> {
  let body = readFileSync(new URL(`../core/fixtures/${recorded.fixture}`, import.meta.url), 'utf8');
  if (recorded.state !== undefined || recorded.period !== undefined) {
    const json = JSON.parse(body) as { result: { rate_plan: { id: string }; state: string; current_period_start: string; current_period_end: string }[] };
    for (const s of json.result) {
      if (s.rate_plan.id !== 'workers_paid') continue;
      if (recorded.state !== undefined) s.state = recorded.state;
      if (recorded.period !== undefined) [s.current_period_start, s.current_period_end] = [recorded.period.start, recorded.period.end];
    }
    body = JSON.stringify(json);
  }
  const fetch = (async () => new Response(body, { status: recorded.status ?? 200, headers: { 'Content-Type': 'application/json' } })) as typeof globalThis.fetch;
  return fetchUsageApi(fetch).readPlan(request);
}

/**
 * A fake UsageApi: it records each request and answers `usage` for METRIC and 0 for the other
 * metrics, or throws `fail`. A plan read answers the recorded response in `plans` for the
 * account, else the free-only one.
 */
class FakeUsageApi implements UsageApi {
  requests: UsageRequest[] = [];
  planRequests: PlanRequest[] = [];
  usage: (request: UsageRequest) => FakeUsage = () => ({ used: 0 });
  fail = new Map<string, Error>();
  plans = new Map<string, RecordedPlan>();

  async readPlan(request: PlanRequest): Promise<PlanRead> {
    this.planRequests.push(request);
    return recordedPlan(request, this.plans.get(request.accountId) ?? FREE_ONLY);
  }

  async read(request: UsageRequest): Promise<UsageReading> {
    this.requests.push(request);
    const error = this.fail.get(request.accountId);
    if (error !== undefined) throw error;
    const { used, last60 = 0, periodUsed = 0, metric = METRIC } = this.usage(request);
    const period = request.period !== undefined;
    const reading = (id: MetricId, values: Omit<MetricReading, 'metric'>): MetricReading => ({ metric: id, used: values.used, last60: values.last60, ...(period ? { periodUsed: values.periodUsed ?? 0 } : {}) });
    return {
      accountId: request.accountId,
      day: request.day,
      dataUntil: request.until.toISOString(),
      metrics: request.metrics.map((m) => (m.id === metric ? reading(m.id, { used, last60, periodUsed }) : reading(m.id, { used: 0, last60: 0 }))),
    };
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

/** Adds an account; the plan is manual unless `planSource` says auto, so detection keeps it. */
function addAccount(accountId: string, label: string, plan: 'free' | 'paid' = 'free', limits?: string, planSource: 'auto' | 'manual' = 'manual') {
  accountStore(db).add({ accountId, label, plan, planSource, tokenEnv: null });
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
    // The plan read needs the token too.
    expect(api.planRequests).toEqual([]);
    expect(titles()).toEqual(['warning Main: plan reads fail', 'warning Main: usage reads fail']);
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

  it('reads the fifteen metrics of a free account in one read and writes one sample for each', async () => {
    addAccount(A, 'Main');
    await runJob();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.metrics.map((m) => m.id)).toEqual(FREE_METRICS);
    const rows = db.prepare('SELECT metric, limit_value FROM usage_samples ORDER BY id').all() as unknown as { metric: string; limit_value: number }[];
    expect(rows.map((r) => [r.metric, r.limit_value])).toEqual([
      ['hyperdrive.queries', 100_000],
      ['workers.requests', 100_000],
      ['kv.reads', 100_000],
      ['kv.writes', 1_000],
      ['kv.deletes', 1_000],
      ['kv.lists', 1_000],
      ['d1.rows_read', 5_000_000],
      ['d1.rows_written', 100_000],
      ['d1.storage', 5_000_000_000],
      ['do.requests', 100_000],
      ['do.duration', 13_000],
      ['do.rows_read', 5_000_000],
      ['do.rows_written', 100_000],
      ['do.storage', 5_000_000_000],
      ['queues.operations', 10_000],
    ]);
  });

  it('reads every metric of a paid account with the period total, and writes day and period samples', async () => {
    addAccount(A, 'Main', 'paid');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
    api.usage = () => ({ used: 900, metric: 'workers.requests', periodUsed: 2_000_000 });
    await runJob();
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({ accountId: A, day: '2026-11-24', until: now, period: '2026-11-23T00:00:00Z' });
    expect(api.requests[0]?.metrics.map((m) => m.id)).toEqual(PAID_METRICS);
    const rows = (db.prepare('SELECT kind, metric, day, used, limit_value FROM usage_samples ORDER BY id').all() as unknown as { kind: string; metric: string; day: string; used: number; limit_value: number }[]).filter(
      (r) => OLDER.includes(r.metric),
    );
    // The day samples have no limit on Workers Paid; the period samples hold the period start and the included amount.
    expect(rows.filter((r) => r.kind === 'day').map((r) => [r.metric, r.day, r.used, r.limit_value])).toEqual([
      ['hyperdrive.queries', '2026-11-24', 0, 0],
      ['workers.requests', '2026-11-24', 900, 0],
      ['kv.reads', '2026-11-24', 0, 0],
      ['kv.writes', '2026-11-24', 0, 0],
      ['kv.deletes', '2026-11-24', 0, 0],
      ['kv.lists', '2026-11-24', 0, 0],
      ['workers.cpu', '2026-11-24', 0, 0],
    ]);
    expect(rows.filter((r) => r.kind === 'period').map((r) => [r.metric, r.day, r.used, r.limit_value])).toEqual([
      ['hyperdrive.queries', '2026-11-23', 0, 0],
      ['workers.requests', '2026-11-23', 2_000_000, 10_000_000],
      ['kv.reads', '2026-11-23', 0, 10_000_000],
      ['kv.writes', '2026-11-23', 0, 1_000_000],
      ['kv.deletes', '2026-11-23', 0, 1_000_000],
      ['kv.lists', '2026-11-23', 0, 1_000_000],
      ['workers.cpu', '2026-11-23', 0, 30_000_000],
    ]);
    expect(notifier.sent).toEqual([]);
  });

  it('reads a period longer than 32 days from its end - 32 days, and stores the period start', async () => {
    addAccount(A, 'Main', 'paid');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json', period: { start: '2026-10-01T00:00:00Z', end: '2026-12-23T00:00:00Z' } });
    api.usage = () => ({ used: 900, metric: 'workers.requests', periodUsed: 7_100_000 });
    await runJob();
    expect(api.requests[0]?.period).toBe('2026-11-21T00:00:00Z');
    expect(db.prepare("SELECT day, used FROM usage_samples WHERE kind = 'period' AND metric = 'workers.requests'").all()).toEqual([{ day: '2026-10-01', used: 7_100_000 }]);
    expect(notifier.sent[0]?.body).toContain('The total counts from 2026-11-21 only, because one read covers at most 32 days.');
  });

  it('measures a paid override against the period total', async () => {
    addAccount(B, 'Side project', 'paid', '{"hyperdrive.queries":500000}');
    api.plans.set(B, { fixture: 'subscriptions-workers-paid.json' });
    api.usage = () => ({ used: 1_000, periodUsed: 400_000 });
    await runJob();
    expect(samples().map((s) => [s.day, s.used, s.limit_value])).toEqual([
      ['2026-11-24', 1_000, 0],
      ['2026-11-23', 400_000, 500_000],
    ]);
    expect(titles()).toEqual(['info Side project: Hyperdrive queries at 80% of the included amount']);
    // Hyperdrive has no paid price, so the alert gives no cost.
    expect(notifier.sent[0]?.body).toBe(
      'Hyperdrive queries 80% (400,000 / 500,000 included) on Side project this billing period, projected 400,000 at the period end. The period ends on 2026-12-23 at 00:00 UTC, in 28d 16h.',
    );
    expect(notifier.sent[0]?.dedupeKey).toBe(usageKey(B, METRIC, '2026-11-23T00:00:00Z', '70'));
  });

  it('stores data_until as the newest minute of the GraphQL response', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-12-01T10:57:31Z');
    // normal.json holds the Hyperdrive, Workers and KV fields; the other products answer no usage.
    const { fetch } = recordedFetch(() => ({ hyperdrive: 'normal.json', workers: 'normal.json', kv: 'normal.json' }));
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

describe('the usage.check job detects the plan', () => {
  const account = () => accountStore(db).get(A);
  const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };

  it.each(['Paid', 'Provisioned', 'Trial', 'AwaitingPayment'])('a workers_paid subscription in state %s turns an auto free account into paid with the period dates', async (state) => {
    addAccount(A, 'Main', 'free', undefined, 'auto');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json', state });
    api.usage = () => ({ used: 95_000 });
    await runJob();
    expect(api.planRequests).toEqual([{ accountId: A, token: 'test-token' }]);
    expect(account()).toMatchObject({ plan: 'paid', planSource: 'auto', detectedPlan: 'paid', ...PERIOD, planCheckedAt: now.toISOString(), planError: null });
    // The same run measures the new plan: the period read, and no Free Hyperdrive alert at 95%.
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.period).toBe(PERIOD.periodStart);
    expect(titles()).toEqual(['info Main: plan changed to Paid']);
    expect(notifier.sent[0]?.dedupeKey).toBe(planKey(A, 'paid', '2026-11-24'));
    expect(notifier.sent[0]?.dedupeKey).toBe(`plan:${A}:paid:2026-11-24`);

    // No change, no alert.
    await runJob();
    expect(notifier.sent).toHaveLength(1);
  });

  it('a Cancelled workers_paid subscription turns an auto paid account free, and the same run reads the Free limits', async () => {
    addAccount(A, 'Main', 'paid', undefined, 'auto');
    api.plans.set(A, { fixture: 'subscriptions-cancelled.json' });
    api.usage = () => ({ used: 75_000 });
    await runJob();
    expect(account()).toMatchObject({ plan: 'free', detectedPlan: 'free', periodStart: null, periodEnd: null, planError: null });
    expect(api.requests).toHaveLength(1);
    expect(titles()).toEqual(['info Main: plan changed to Free', 'info Main: Hyperdrive queries at 75%']);
    expect(notifier.sent[0]?.dedupeKey).toBe(`plan:${A}:free:2026-11-24`);
  });

  it('a manual account keeps its plan but gets the detected plan, with no alert', async () => {
    addAccount(A, 'Main', 'free', undefined, 'manual');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
    await runJob();
    expect(account()).toMatchObject({ plan: 'free', planSource: 'manual', detectedPlan: 'paid', ...PERIOD });
    expect(api.requests).toHaveLength(1);
    expect(notifier.sent).toEqual([]);
  });

  it('a free-only account stays free with no alert', async () => {
    addAccount(A, 'Main', 'free', undefined, 'auto');
    await runJob();
    expect(account()).toMatchObject({ plan: 'free', detectedPlan: 'free', periodEnd: null });
    expect(notifier.sent).toEqual([]);
  });

  it('a 403 keeps the stored plan and period, sets plan_error, and sends one error alert per episode with no recovery alert', async () => {
    addAccount(A, 'Main', 'free', undefined, 'auto');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
    await runJob();
    expect(titles()).toEqual(['info Main: plan changed to Paid']);

    api.plans.set(A, { fixture: 'subscriptions-403.json', status: 403 });
    const error = 'Cloudflare subscriptions answered HTTP 403: Unauthorized to access requested resource';
    await expect(runJob()).rejects.toThrow(`Main (${A}): plan read: ${error}`);
    await expect(runJob()).rejects.toThrow(error);
    expect(account()).toMatchObject({ plan: 'paid', detectedPlan: 'paid', ...PERIOD, planCheckedAt: now.toISOString(), planError: error });
    expect(titles().slice(1)).toEqual(['warning Main: plan reads fail']);
    expect(notifier.sent[1]?.dedupeKey).toBe(`plan.error:${A}`);
    expect(notifier.sent[1]?.body).toBe(`flarealoy could not read the plan of Main (${A}): ${error}. It keeps the stored plan, paid.`);
    expect(keys(planErrorKey(A))).toEqual([planErrorKey(A)]);

    // A read that works clears the error and releases the key, with no recovery alert.
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
    await runJob();
    expect(account()?.planError).toBeNull();
    expect(keys(planErrorKey(A))).toEqual([]);
    expect(notifier.sent).toHaveLength(2);

    // A new failure is a new episode.
    api.plans.set(A, { fixture: 'subscriptions-403.json', status: 403 });
    await expect(runJob()).rejects.toThrow(error);
    expect(titles().slice(2)).toEqual(['warning Main: plan reads fail']);
  });

  it('a failed plan read still reads the usage with the stored plan', async () => {
    addAccount(A, 'Main', 'free', undefined, 'auto');
    api.plans.set(A, { fixture: 'subscriptions-403.json', status: 403 });
    api.usage = () => ({ used: 75_000 });
    await expect(runJob()).rejects.toThrow('plan read');
    expect(account()).toMatchObject({ plan: 'free', detectedPlan: null, planCheckedAt: null });
    expect(samples()).toHaveLength(1);
    expect(titles()).toEqual(['warning Main: plan reads fail', 'info Main: Hyperdrive queries at 75%']);
  });
});

describe('the usage.check job on a paid account', () => {
  const REQUESTS = 'workers.requests';
  const PERIOD_START = '2026-11-23T00:00:00Z';
  const paidKey = (level: '70' | '90' | '100' | 'projection', period = PERIOD_START) => usageKey(A, REQUESTS, period, level);

  beforeEach(() => {
    addAccount(A, 'Main', 'paid');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
  });

  it('sends nothing under 70% of the included amount', async () => {
    api.usage = () => ({ used: 500_000, metric: REQUESTS, periodUsed: 6_999_999 });
    await runJob();
    expect(notifier.sent).toEqual([]);
  });

  it('alerts each level once a period: 70% info, 90% warning, 100% critical, with the cost and no block text', async () => {
    let periodUsed = 7_000_000;
    api.usage = () => ({ used: 500_000, metric: REQUESTS, periodUsed });
    await runJob();
    expect(titles()).toEqual(['info Main: Workers requests at 70% of the included amount']);
    expect(notifier.sent[0]?.dedupeKey).toBe(paidKey('70'));

    // A later day of the same period sends no 70 again.
    now = new Date('2026-12-02T08:00:00.000Z');
    await runJob();
    expect(notifier.sent).toHaveLength(1);

    periodUsed = 9_000_000;
    await runJob();
    expect(titles().slice(1)).toEqual(['warning Main: Workers requests at 90% of the included amount']);

    periodUsed = 10_500_000;
    await runJob();
    expect(titles().slice(2)).toEqual(['critical Main: Workers requests over the included amount']);
    expect(notifier.sent[2]?.dedupeKey).toBe(paidKey('100'));
    expect(notifier.sent[2]?.body).toContain('The estimated overage cost is $0.15 now');
    expect(notifier.sent[2]?.body).not.toContain('block');
    await runJob();
    expect(notifier.sent).toHaveLength(3);
  });

  it('sends the projection over the included amount with its cost', async () => {
    // 2026-11-24T08:00 to 2026-12-23T00:00 is 41,280 minutes; at 12,000 an hour that is 8,256,000 more.
    api.usage = () => ({ used: 500_000, last60: 12_000, metric: REQUESTS, periodUsed: 3_000_000 });
    await runJob();
    expect(titles()).toEqual(['warning Main: Workers requests projected over the included amount']);
    expect(notifier.sent[0]?.body).toContain('projected 11,256,000 at the period end. The estimated overage cost is $0.00 now and $0.38 at the period end');
    expect(notifier.sent[0]?.dedupeKey).toBe(paidKey('projection'));
  });

  it('sends no alert for Hyperdrive, which has no limit on Workers Paid, and stores its period total', async () => {
    api.usage = () => ({ used: 150_000, periodUsed: 5_000_000 });
    await runJob();
    expect(notifier.sent).toEqual([]);
    expect(samples().map((s) => [s.day, s.used, s.limit_value])).toEqual([
      ['2026-11-24', 150_000, 0],
      ['2026-11-23', 5_000_000, 0],
    ]);
  });

  it('alerts again in the next period', async () => {
    api.usage = () => ({ used: 500_000, metric: REQUESTS, periodUsed: 7_500_000 });
    await runJob();
    expect(notifier.sent).toHaveLength(1);

    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json', period: { start: '2026-12-23T00:00:00Z', end: '2027-01-23T00:00:00Z' } });
    now = new Date('2026-12-23T00:15:00.000Z');
    await runJob();
    expect(titles()).toEqual(['info Main: Workers requests at 75% of the included amount', 'info Main: Workers requests at 75% of the included amount']);
    expect(notifier.sent[1]?.dedupeKey).toBe(paidKey('70', '2026-12-23T00:00:00Z'));
    expect(api.requests.at(-1)?.period).toBe('2026-12-23T00:00:00Z');
  });

  it('uses the calendar month when no period is known', async () => {
    api.plans.set(A, { fixture: 'subscriptions-403.json', status: 403 });
    api.usage = () => ({ used: 500_000, metric: REQUESTS, periodUsed: 7_000_000 });
    await expect(runJob()).rejects.toThrow('plan read');
    expect(api.requests[0]?.period).toBe('2026-11-01T00:00:00Z');
    expect(notifier.sent.map((m) => m.dedupeKey)).toEqual([`plan.error:${A}`, paidKey('70', '2026-11-01T00:00:00Z')]);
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

/**
 * A fake fetch for the Node adapter, with recorded answers. A subscriptions read answers the file
 * in `plans` for the account (else the free-only one). A GraphQL request answers the recorded file
 * of its product (by its dataset), or an HTTP error status with an error message; a product with
 * no entry answers no usage (empty-all.json). The answers are read at each call, so a test can
 * change them between runs. It records the products it was asked for.
 */
function recordedFetch(answers: () => Partial<Record<'hyperdrive' | 'workers' | 'kv' | 'd1' | 'do' | 'queues', string | number>>, plans: Record<string, string> = {}) {
  const asked: string[] = [];
  const respond = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/subscriptions')) {
      const account = url.split('/accounts/')[1]?.split('/')[0] ?? '';
      return respond(readFileSync(new URL(`../core/fixtures/${plans[account] ?? 'subscriptions-free.json'}`, import.meta.url), 'utf8'));
    }
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    const product = query.includes('d1AnalyticsAdaptiveGroups') || query.includes('d1StorageAdaptiveGroups')
      ? 'd1'
      : query.includes('durableObjects')
        ? 'do'
        : query.includes('queueMessageOperations')
          ? 'queues'
          : query.includes('hyperdrive')
            ? 'hyperdrive'
            : query.includes('kvOperations')
              ? 'kv'
              : 'workers';
    asked.push(product);
    const answer = answers()[product] ?? 'empty-all.json';
    if (typeof answer === 'number') return respond(JSON.stringify({ errors: [{ message: 'internal error' }] }), answer);
    return respond(readFileSync(new URL(`./fixtures/${answer}`, import.meta.url), 'utf8'));
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

describe('the usage.check job on the D1, Durable Objects and Queues metrics', () => {
  const rowsOf = (kind: 'day' | 'period') =>
    (db.prepare('SELECT account_id, metric, day, used, limit_value FROM usage_samples WHERE kind = ? ORDER BY id').all(kind) as unknown as { account_id: string; metric: string; day: string; used: number; limit_value: number }[]).filter((r) =>
      NEW_METRICS.includes(r.metric),
    );

  it('reads each new metric from the recorded responses on both plans, in one request for each product', async () => {
    addAccount(A, 'Main');
    addAccount(B, 'Side project', 'paid');
    now = new Date('2026-12-05T10:57:31Z');
    const recorded = { hyperdrive: 'paid-period.json', workers: 'paid-period.json', kv: 'paid-period.json', d1: 'd1.json', do: 'durable-objects.json', queues: 'queues.json' };
    const fake = recordedFetch(() => recorded, { [B]: 'subscriptions-workers-paid.json' });
    await runJob(checkJob({ usageApi: null, fetch: fake.fetch })).catch(() => undefined);
    expect(fake.asked).toEqual(['hyperdrive', 'workers', 'kv', 'd1', 'do', 'queues', 'hyperdrive', 'workers', 'kv', 'd1', 'do', 'queues']);
    // The free account: the day totals against the Free daily limits; the gauges are the newest size.
    expect(rowsOf('day').filter((r) => r.account_id === A).map((r) => [r.metric, r.used, r.limit_value])).toEqual([
      ['d1.rows_read', 1_200_000, 5_000_000],
      ['d1.rows_written', 30_000, 100_000],
      ['d1.storage', 3_500_000_000, 5 * GB],
      ['do.requests', 80_000, 100_000],
      // 1,234.57 GB-s: the duration comes in GB-s (see the note in durable-objects.json).
      ['do.duration', 1_235, 13_000],
      ['do.rows_read', 4_000_000, 5_000_000],
      ['do.rows_written', 95_000, 100_000],
      ['do.storage', 4_500_000_000, 5 * GB],
      ['queues.operations', 7_100, 10_000],
    ]);
    // The paid account: the period totals against the included amounts, from the period start.
    expect(rowsOf('period').map((r) => [r.account_id, r.metric, r.day, r.used, r.limit_value])).toEqual(
      [
        ['d1.rows_read', 900_000_000, 25_000_000_000],
        ['d1.rows_written', 4_000_000, 50_000_000],
        ['d1.storage', 3_500_000_000, 5 * GB],
        ['do.requests', 950_000, 1_000_000],
        ['do.duration', 401_234, 400_000],
        ['do.rows_read', 30_000_000, 25_000_000_000],
        ['do.rows_written', 2_000_000, 50_000_000],
        ['do.storage', 4_500_000_000, 5 * GB],
        ['queues.operations', 9_263, 1_000_000],
      ].map(([metric, used, limit]) => [B, metric, '2026-11-23', used, limit]),
    );
    const sent = titles();
    expect(sent).toEqual(
      expect.arrayContaining([
        'info Main: D1 storage at 70%',
        'info Main: Durable Objects requests at 80%',
        'info Main: Durable Objects rows read at 80%',
        'warning Main: Durable Objects rows written at 95%',
        'warning Main: Durable Objects storage at 90%',
        'info Main: Queues operations at 71%',
        'info Side project: D1 storage at 70% of the included amount',
        'warning Side project: Durable Objects requests at 95% of the included amount',
        'critical Side project: Durable Objects duration over the included amount',
        'warning Side project: Durable Objects storage at 90% of the included amount',
      ]),
    );
    const duration = notifier.sent.find((m) => m.title === 'Side project: Durable Objects duration over the included amount');
    // 1,234 GB-s above 400,000 at $12.50 per million GB-s.
    expect(duration?.body).toContain('Durable Objects duration 100% (401,234 GB-s / 400,000 GB-s included)');
    expect(duration?.body).toContain('The estimated overage cost is $0.02 now');
  });

  it('projects the D1 rows from the last full hour of the recorded hourly data', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-12-05T10:57:31Z');
    const fake = recordedFetch(() => ({ d1: 'd1.json', queues: 'queues.json' }));
    await runJob(checkJob({ usageApi: null, fetch: fake.fetch }));
    // 30,000 rows written today and 6,000 in the 09:00 hour; 785 minutes from 10:55 (the newest
    // minute, from Queues) to 00:00 UTC: 30,000 + 100 x 785.
    const alert = notifier.sent.find((m) => m.title === 'Main: D1 rows written projected over the limit');
    expect(alert).toMatchObject({
      severity: 'warning',
      body: 'D1 rows written 30% (30,000 / 100,000) on Main, projected 108,500 at 00:00 UTC. The limit resets at 00:00 UTC, in 13h 5m.',
      dedupeKey: usageKey(A, 'd1.rows_written', '2026-12-05', 'projection'),
    });
    // 1,200,000 rows read and 240,000 in the last full hour stay under 5,000,000.
    expect(titles().filter((t) => t.includes('D1 rows read'))).toEqual([]);
  });

  it('keeps the other products when the D1 request fails: their samples and alerts, one error alert, then the recovery', async () => {
    addAccount(A, 'Main');
    now = new Date('2026-12-05T10:57:31Z');
    let d1: string | number = 500;
    const fake = recordedFetch(() => ({ d1, queues: 'queues.json' }));
    const job = checkJob({ usageApi: null, fetch: fake.fetch });
    await expect(runJob(job)).rejects.toThrow(`Main (${A}): D1: Cloudflare GraphQL answered HTTP 500: internal error`);
    const metrics = () => (db.prepare('SELECT DISTINCT metric FROM usage_samples ORDER BY id').all() as { metric: string }[]).map((r) => r.metric);
    expect(metrics()).toEqual(FREE_METRICS.filter((m) => !m.startsWith('d1.')));
    expect(titles()).toEqual(['warning Main: usage reads fail', 'info Main: Queues operations at 71%']);
    expect(notifier.sent[0]?.body).toBe(`flarealoy could not read the usage of Main (${A}): D1: Cloudflare GraphQL answered HTTP 500: internal error`);

    // The same failure again: no second error alert.
    now = new Date('2026-12-05T11:12:31Z');
    await expect(runJob(job)).rejects.toThrow('D1: Cloudflare GraphQL answered HTTP 500');
    expect(notifier.sent).toHaveLength(2);

    // D1 answers again: the recovery alert, and the D1 samples and alerts.
    d1 = 'd1.json';
    now = new Date('2026-12-05T11:27:31Z');
    await runJob(job);
    expect(titles().slice(2)).toEqual(expect.arrayContaining(['info Main: usage reads work again', 'info Main: D1 storage at 70%']));
    expect(metrics()).toEqual(expect.arrayContaining(['d1.rows_read', 'd1.rows_written', 'd1.storage']));
    expect(keys(usageErrorKey(A))).toEqual([]);
  });

  it('alerts a storage gauge at 70%, 90% and 100% of 5 GB, each level once a UTC day while it stays above it', async () => {
    addAccount(A, 'Main');
    let used = 3_500_000_000;
    api.usage = () => ({ used, metric: 'd1.storage' });
    await runJob();
    await runJob();
    expect(titles()).toEqual(['info Main: D1 storage at 70%']);
    expect(notifier.sent[0]?.dedupeKey).toBe(usageKey(A, 'd1.storage', '2026-11-24', '70'));
    expect(notifier.sent[0]?.body).toBe('D1 storage 70% (3.50 GB / 5.00 GB) on Main. The Free plan limit is a total, so it does not reset at 00:00 UTC.');
    used = 4_500_000_000;
    await runJob();
    used = 5_000_000_000;
    await runJob();
    await runJob();
    expect(titles()).toEqual(['info Main: D1 storage at 70%', 'warning Main: D1 storage at 90%', 'critical Main: D1 storage at the limit']);

    // The next UTC day the size is still at 5 GB: one message with the highest level, and every level is held.
    now = new Date('2026-11-25T08:00:00.000Z');
    await runJob();
    await runJob();
    expect(titles().slice(3)).toEqual(['critical Main: D1 storage at the limit']);
    const prefix = `usage:${A}:d1.storage:2026-11-25:`;
    expect(keys(prefix).sort()).toEqual([`${prefix}100`, `${prefix}70`, `${prefix}90`]);

    // Under 70% sends nothing.
    now = new Date('2026-11-26T08:00:00.000Z');
    used = 1_000_000_000;
    await runJob();
    expect(notifier.sent).toHaveLength(4);
  });

  it('alerts a paid storage gauge once a UTC day, with the estimated GB-month cost', async () => {
    addAccount(A, 'Main', 'paid');
    api.plans.set(A, { fixture: 'subscriptions-workers-paid.json' });
    api.usage = () => ({ used: 6_000_000_000, periodUsed: 6_000_000_000, metric: 'do.storage' });
    await runJob();
    expect(notifier.sent).toEqual([
      {
        title: 'Main: Durable Objects storage over the included amount',
        body: 'Durable Objects storage 120% (6.00 GB / 5.00 GB included) on Main. At this size, the estimated storage cost is $0.20 a month, at $0.20 per GB-month above the included amount. This is an estimate: Cloudflare bills the average size over the month.',
        severity: 'critical',
        dedupeKey: usageKey(A, 'do.storage', '2026-11-24', '100'),
      },
    ]);
    await runJob();
    now = new Date('2026-11-25T08:00:00.000Z');
    await runJob();
    expect(notifier.sent.map((m) => m.dedupeKey)).toEqual([usageKey(A, 'do.storage', '2026-11-24', '100'), usageKey(A, 'do.storage', '2026-11-25', '100')]);
  });
});
