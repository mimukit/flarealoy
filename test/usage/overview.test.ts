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

  it('shows a paid account without overrides with no limit, never at risk', () => {
    accountStore(db).add({ accountId: B, label: 'example-paid', plan: 'paid', tokenEnv: null });
    expect(usage().accounts).toEqual([{ accountId: B, label: 'example-paid', plan: 'paid', state: 'none', metrics: [] }]);

    // Samples from a time on the free plan stay visible, with no limit and no percent.
    sample(B, 'workers.requests', '2026-12-01', '09:50', 250000);
    expect(usage().accounts[0]?.state).toBe('none');
    expect(metricOf(B, 'workers.requests')).toMatchObject({ used: 250000, limit: null, percent: null, state: 'none', overridden: false });
  });

  // Plan 0008 phase 3: a paid override replaces the included amount of the billing period, not a
  // day limit, so the day view shows no limit. Phase 5 adds the period meters.
  it('a paid account with an override shows the day total with no day limit', () => {
    accountStore(db).add({ accountId: B, label: 'example-paid', plan: 'paid', tokenEnv: null });
    accountStore(db).set(B, { limits: JSON.stringify({ 'workers.requests': 1000000 }) });
    sample(B, 'workers.requests', '2026-12-01', '09:50', 950000);
    expect(usage().accounts[0]?.metrics.map((m) => m.metric)).toEqual(['workers.requests']);
    expect(metricOf(B, 'workers.requests')).toMatchObject({ used: 950000, limit: null, overridden: false, percent: null, state: 'none' });
  });

  it('reads the day samples only, not the period samples of a paid account', () => {
    accountStore(db).add({ accountId: B, label: 'example-paid', plan: 'paid', tokenEnv: null });
    sample(B, 'workers.requests', '2026-12-01', '09:50', 1200, 0);
    // A period sample, written after the day sample, with the period start in day.
    sample(B, 'workers.requests', '2026-11-23', '09:50', 7_000_000, 10_000_000, '2026-12-01', 'period');
    expect(metricOf(B, 'workers.requests')).toMatchObject({ used: 1200, today: { day: '2026-12-01', points: [{ minute: 590, used: 1200 }] }, lastDays: [] });
    expect(metricOf(B, 'workers.requests')?.daily).toEqual([{ day: '2026-12-01', used: 1200 }]);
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
