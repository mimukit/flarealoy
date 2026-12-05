// Phase 3 (#25): the usage section of the web monitor overview, built from usage_samples and
// core_accounts on an in-memory database with fixture rows. Plan 0008 phase 4: the D1, Durable
// Objects and Queues metrics.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overviewSchema } from '../../src/core/overview.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { readOverview } from '../../src/node/overview.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import type { MetricId } from '../../src/modules/usage/core/limits.js';
import { buildUsageSection } from '../../src/modules/usage/core/overview.js';
import { sqliteSampleStore } from '../../src/modules/usage/node/samples-store.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const NOW = new Date('2026-12-01T10:00:00.000Z');

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(MEMORY);
});
afterEach(() => db.close());

/** One sample of `metric` on `day`, read at `at` (HH:MM) with its data until the same time. */
function sample(accountId: string, metric: MetricId, day: string, at: string, used: number, limitValue = 100000, sampledDay = day, kind: 'day' | 'period' = 'day') {
  sqliteSampleStore(db).add({ accountId, metric, kind, day, sampledAt: `${sampledDay}T${at}:30.000Z`, dataUntil: `${sampledDay}T${at}:00Z`, used, limitValue });
}

const usage = () => readOverview(db, NOW).usage;
const metricOf = (accountId: string, metric: string) => {
  const account = usage().accounts.find((a) => a.accountId === accountId);
  return account?.metrics.find((m) => m.metric === metric);
};

describe('the usage section', () => {
  it('is an empty list on an empty database', () => {
    const overview = readOverview(db, NOW);
    expect(overview.usage).toEqual({ accounts: [] });
    expect(overviewSchema.parse(overview)).toEqual(overview);
  });

  it('shows a free account under 70% as ok, with every metric, the reset countdown and today series', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'hyperdrive.queries', '2026-12-01', '09:30', 20000);
    sample(A, 'hyperdrive.queries', '2026-12-01', '09:45', 30500);
    const [account] = usage().accounts;
    expect(account).toMatchObject({ accountId: A, label: 'example-shop', plan: 'free', state: 'ok' });
    expect(account?.metrics.map((m) => m.metric)).toEqual([
      'hyperdrive.queries',
      'workers.requests',
      'kv.reads',
      'kv.writes',
      'kv.deletes',
      'kv.lists',
      'd1.rows_read',
      'd1.rows_written',
      'd1.storage',
      'do.requests',
      'do.duration',
      'do.rows_read',
      'do.rows_written',
      'do.storage',
      'queues.operations',
    ]);
    expect(metricOf(A, 'hyperdrive.queries')).toEqual({
      metric: 'hyperdrive.queries',
      label: 'Hyperdrive queries',
      used: 30500,
      limit: 100000,
      overridden: false,
      percent: 30,
      state: 'ok',
      sampledAt: '2026-12-01T09:45:30.000Z',
      dataUntil: '2026-12-01T09:45:00Z',
      stale: false,
      resetsInSeconds: 14 * 3600,
      kind: 'day',
      unit: null,
      gauge: false,
      cost: null,
      today: { day: '2026-12-01', points: [{ minute: 570, used: 20000 }, { minute: 585, used: 30500 }] },
      lastDays: [],
      daily: [{ day: '2026-12-01', used: 30500 }],
    });
    // A metric with no sample yet has no data, so it shows as old.
    expect(metricOf(A, 'kv.reads')).toMatchObject({ used: 0, limit: 100000, percent: 0, state: 'ok', dataUntil: null, sampledAt: null, stale: true });
  });

  it('shows the D1, Durable Objects and Queues metrics of a free account against their Free limits, and the section parses', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'd1.storage', '2026-12-01', '09:50', 3_500_000_000, 5_000_000_000);
    sample(A, 'do.duration', '2026-12-01', '09:50', 1_235, 13_000);
    sample(A, 'queues.operations', '2026-12-01', '09:50', 10_000, 10_000);
    expect(metricOf(A, 'd1.storage')).toMatchObject({ label: 'D1 storage', used: 3_500_000_000, limit: 5_000_000_000, percent: 70, state: 'warn' });
    expect(metricOf(A, 'do.duration')).toMatchObject({ used: 1_235, limit: 13_000, percent: 9, state: 'ok' });
    expect(metricOf(A, 'queues.operations')).toMatchObject({ percent: 100, state: 'over' });
    expect(usage().accounts[0]?.state).toBe('over');
    const overview = readOverview(db, NOW);
    expect(overviewSchema.parse(overview)).toEqual(overview);
  });

  it('shows 70% to under 100% as warn, and 100% or more as over, and the account takes its worst state', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'hyperdrive.queries', '2026-12-01', '09:50', 70000);
    sample(A, 'kv.writes', '2026-12-01', '09:50', 999);
    expect(metricOf(A, 'hyperdrive.queries')).toMatchObject({ percent: 70, state: 'warn' });
    expect(metricOf(A, 'kv.writes')).toMatchObject({ percent: 99, state: 'warn' });
    expect(usage().accounts[0]?.state).toBe('warn');

    sample(A, 'kv.writes', '2026-12-01', '09:55', 1250);
    expect(metricOf(A, 'kv.writes')).toMatchObject({ used: 1250, limit: 1000, percent: 125, state: 'over' });
    expect(usage().accounts[0]?.state).toBe('over');
  });

  it('uses the account limit override', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    accountStore(db).set(A, { limits: JSON.stringify({ 'kv.writes': 2000 }) });
    sample(A, 'kv.writes', '2026-12-01', '09:50', 1500);
    expect(metricOf(A, 'kv.writes')).toMatchObject({ limit: 2000, overridden: true, percent: 75, state: 'warn' });
  });

  // Plan 0008 phase 5: a paid account shows its billing period totals against the included
  // amounts, with the estimated overage cost, and keeps its day series for the charts.
  describe('a paid account', () => {
    const PERIOD = { plan: 'paid' as const, periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
    const addPaid = () => {
      accountStore(db).add({ accountId: B, label: 'example-paid', plan: 'paid', tokenEnv: null });
      accountStore(db).planDetected(B, PERIOD, '2026-12-01T09:50:10.000Z');
    };

    it('shows the period totals against the included amounts, with the cost and the period end, and keeps its day series', () => {
      addPaid();
      sample(B, 'workers.requests', '2026-12-01', '09:50', 1200, 0);
      sample(B, 'workers.requests', '2026-11-23', '09:50', 12_000_000, 10_000_000, '2026-12-01', 'period');
      sample(B, 'hyperdrive.queries', '2026-11-23', '09:50', 2_400_000, 0, '2026-12-01', 'period');
      sample(B, 'd1.storage', '2026-12-01', '09:50', 73_728, 0);
      sample(B, 'd1.storage', '2026-11-23', '09:50', 73_728, 5_000_000_000, '2026-12-01', 'period');
      const account = usage().accounts[0];
      expect(account).toMatchObject({
        plan: 'paid',
        planSource: 'auto',
        detectedPlan: 'paid',
        planError: null,
        planCheckedAt: '2026-12-01T09:50:10.000Z',
        periodStart: '2026-11-23T00:00:00Z',
        periodEnd: '2026-12-23T00:00:00Z',
        resetsAt: '2026-12-23T00:00:00Z',
        state: 'over',
      });
      // Every metric of Workers Paid, Hyperdrive and workers.cpu included.
      expect(account?.metrics).toHaveLength(16);
      const resets = (Date.parse('2026-12-23T00:00:00Z') - NOW.getTime()) / 1000;
      expect(metricOf(B, 'workers.requests')).toMatchObject({
        kind: 'period',
        used: 12_000_000,
        limit: 10_000_000,
        percent: 120,
        state: 'over',
        cost: 0.6,
        unit: null,
        gauge: false,
        resetsInSeconds: resets,
        sampledAt: '2026-12-01T09:50:30.000Z',
        today: { day: '2026-12-01', points: [{ minute: 590, used: 1200 }] },
        daily: [{ day: '2026-12-01', used: 1200 }],
      });
      expect(metricOf(B, 'hyperdrive.queries')).toMatchObject({ kind: 'period', used: 2_400_000, limit: null, percent: null, state: 'none', cost: null });
      expect(metricOf(B, 'd1.storage')).toMatchObject({ kind: 'period', gauge: true, unit: 'bytes', used: 73_728, limit: 5_000_000_000, percent: 0, state: 'ok', cost: 0 });
      expect(metricOf(B, 'workers.cpu')).toMatchObject({ unit: 'ms', used: 0, limit: 30_000_000, sampledAt: null, stale: true });
      const overview = readOverview(db, NOW);
      expect(overviewSchema.parse(overview)).toEqual(overview);
    });

    it('counts the total of an earlier period as 0', () => {
      addPaid();
      sample(B, 'workers.requests', '2026-10-23', '09:50', 9_000_000, 10_000_000, '2026-12-01', 'period');
      expect(metricOf(B, 'workers.requests')).toMatchObject({ used: 0, percent: 0, state: 'ok', cost: 0 });
    });

    it('uses an override in place of the included amount, and the calendar month without a stored period', () => {
      accountStore(db).add({ accountId: B, label: 'example-paid', plan: 'paid', tokenEnv: null });
      accountStore(db).set(B, { limits: JSON.stringify({ 'workers.requests': 1_000_000 }) });
      sample(B, 'workers.requests', '2026-12-01', '09:50', 950_000, 1_000_000, '2026-12-01', 'period');
      expect(metricOf(B, 'workers.requests')).toMatchObject({ used: 950_000, limit: 1_000_000, overridden: true, percent: 95, state: 'warn', cost: 0 });
      expect(usage().accounts[0]).toMatchObject({ periodEnd: null, resetsAt: '2027-01-01T00:00:00Z', detectedPlan: null });
    });
  });

  it('gives a free account the next 00:00 UTC as its reset, and the plan fields', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    accountStore(db).planFailed(A, 'HTTP 403: Billing: Read is missing');
    expect(usage().accounts[0]).toMatchObject({ planSource: 'auto', detectedPlan: null, planError: 'HTTP 403: Billing: Read is missing', planCheckedAt: null, periodEnd: null, resetsAt: '2026-12-02T00:00:00Z' });
    expect(metricOf(A, 'kv.reads')).toMatchObject({ kind: 'day', unit: null, gauge: false, cost: null });
  });

  it('marks data older than 30 minutes as stale, and data of exactly 30 minutes as fresh', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'hyperdrive.queries', '2026-12-01', '09:29', 100);
    sample(A, 'workers.requests', '2026-12-01', '09:29', 100);
    // sampledAt 09:29:30 is 30m30s before NOW.
    expect(metricOf(A, 'hyperdrive.queries')).toMatchObject({ stale: true, dataUntil: '2026-12-01T09:29:00Z' });
    const fresh = buildUsageSection(
      {
        accounts: [{ accountId: A, label: 'example-shop', plan: 'free', limits: null }],
        latest: [{ accountId: A, metric: 'hyperdrive.queries', day: '2026-12-01', sampledAt: '2026-12-01T09:30:00.000Z', dataUntil: '2026-12-01T09:29:00Z', used: 1 }],
        recent: [],
        daily: [],
      },
      NOW,
    );
    expect(fresh.accounts[0]?.metrics[0]?.stale).toBe(false);
  });

  it('counts today from 0 when the newest sample is from an earlier day', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'hyperdrive.queries', '2026-11-30', '23:45', 99000);
    expect(metricOf(A, 'hyperdrive.queries')).toMatchObject({ used: 0, percent: 0, state: 'ok', stale: true, dataUntil: '2026-11-30T23:45:00Z', today: { day: '2026-12-01', points: [] } });
  });

  it('gives the last 7 days before today as series, and the highest total of each day for 90 days', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    sample(A, 'kv.reads', '2026-09-02', '12:00', 5); // 90 days before today: past the window
    sample(A, 'kv.reads', '2026-09-03', '12:00', 6); // 89 days before today: in the window
    sample(A, 'kv.reads', '2026-11-23', '12:00', 7); // 8 days before today: daily only
    sample(A, 'kv.reads', '2026-11-24', '06:00', 10);
    sample(A, 'kv.reads', '2026-11-24', '18:00', 40);
    sample(A, 'kv.reads', '2026-11-30', '23:45', 80);
    // The closing read of 2026-11-30, taken after midnight, with its data until 00:00.
    sqliteSampleStore(db).add({ accountId: A, metric: 'kv.reads', day: '2026-11-30', sampledAt: '2026-12-01T00:00:30.000Z', dataUntil: '2026-12-01T00:00:00.000Z', used: 90, limitValue: 100000 });
    sample(A, 'kv.reads', '2026-12-01', '00:15', 3);
    const m = metricOf(A, 'kv.reads');
    expect(m?.today).toEqual({ day: '2026-12-01', points: [{ minute: 15, used: 3 }] });
    expect(m?.lastDays).toEqual([
      { day: '2026-11-24', points: [{ minute: 360, used: 10 }, { minute: 1080, used: 40 }] },
      { day: '2026-11-30', points: [{ minute: 1425, used: 80 }, { minute: 1440, used: 90 }] },
    ]);
    expect(m?.daily).toEqual([
      { day: '2026-09-03', used: 6 },
      { day: '2026-11-23', used: 7 },
      { day: '2026-11-24', used: 40 },
      { day: '2026-11-30', used: 90 },
      { day: '2026-12-01', used: 3 },
    ]);
  });

  it('skips the samples of a removed account', () => {
    sample(A, 'hyperdrive.queries', '2026-12-01', '09:50', 1);
    expect(usage().accounts).toEqual([]);
  });
});
