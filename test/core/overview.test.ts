// Phase 3 (#25): the service section of the web monitor overview (the last run of each job and the
// last sent alerts), the whole overview document and its zod schema, on an in-memory database.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServiceSection, overviewSchema } from '../../src/core/overview.js';
import { sqliteAlertLog } from '../../src/node/alert-log.js';
import { overviewProvider, readOverview } from '../../src/node/overview.js';
import { sqliteJobRuns } from '../../src/node/scheduler.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(MEMORY);
});
afterEach(() => db.close());

describe('the overview', () => {
  it('on an empty database has every section with an empty list, and matches the schema', () => {
    const overview = readOverview(db, NOW);
    expect(overview).toEqual({
      generatedAt: '2026-12-01T10:00:00.000Z',
      usage: { accounts: [] },
      security: { zones: [] },
      service: { jobs: [], alerts: [], runnable: [] },
    });
    expect(overviewSchema.parse(overview)).toEqual(overview);
  });

  it('the provider reads the database at the time it gets, and its JSON matches the schema', async () => {
    const provide = overviewProvider(db);
    const json = JSON.parse(JSON.stringify(await provide(NOW))) as unknown;
    expect(overviewSchema.parse(json)).toMatchObject({ generatedAt: '2026-12-01T10:00:00.000Z' });
  });

  it('refuses a document with an unknown state', () => {
    const overview = readOverview(db, NOW);
    expect(() => overviewSchema.parse({ ...overview, service: { jobs: [{ job: 'x', startedAt: 'a', finishedAt: 'b', status: 'maybe', error: null }], alerts: [], runnable: [] } })).toThrow();
  });
});

describe('the service section', () => {
  it('shows the last run of each job by name, with a failed run and its error', () => {
    const runs = sqliteJobRuns(db);
    runs.record({ job: 'usage.check', startedAt: '2026-12-01T09:45:00.000Z', finishedAt: '2026-12-01T09:45:04.000Z', status: 'error', error: 'HTTP 500' });
    runs.record({ job: 'core.heartbeat', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', status: 'ok', error: null });
    runs.record({ job: 'usage.check', startedAt: '2026-12-01T09:30:00.000Z', finishedAt: '2026-12-01T09:30:02.000Z', status: 'ok', error: null });
    runs.record({ job: 'usage.check', startedAt: '2026-12-01T09:45:00.000Z', finishedAt: '2026-12-01T09:45:04.000Z', status: 'error', error: 'HTTP 500' });
    expect(readOverview(db, NOW).service.jobs).toEqual([
      { job: 'core.heartbeat', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', status: 'ok', error: null },
      { job: 'usage.check', startedAt: '2026-12-01T09:45:00.000Z', finishedAt: '2026-12-01T09:45:04.000Z', status: 'error', error: 'HTTP 500' },
    ]);
  });

  it('gives each job of the running service its interval, and no job outside the service', () => {
    const jobs = [
      { name: 'core.heartbeat', intervalMs: 86_400_000 },
      { name: 'usage.check', intervalMs: 900_000 },
      { name: 'security.diff', intervalMs: 7_200_000 },
    ];
    const service = readOverview(db, NOW, jobs).service;
    expect(service.runnable).toEqual([
      { name: 'core.heartbeat', interval: '1d' },
      { name: 'usage.check', interval: '15m' },
      { name: 'security.diff', interval: '2h' },
    ]);
    expect(overviewSchema.shape.service.parse(service)).toEqual(service);
    expect(readOverview(db, NOW).service.runnable).toEqual([]);
  });

  it('shows the last 20 sent alerts, newest first, without the keys', () => {
    const log = sqliteAlertLog(db);
    for (let i = 1; i <= 25; i++) {
      log.record({ dedupeKey: `test:${i}`, title: `alert ${i}`, severity: i === 25 ? 'critical' : 'info', sentAt: `2026-12-01T09:${String(i).padStart(2, '0')}:00.000Z` });
    }
    const alerts = readOverview(db, NOW).service.alerts;
    expect(alerts).toHaveLength(20);
    expect(alerts[0]).toEqual({ title: 'alert 25', severity: 'critical', sentAt: '2026-12-01T09:25:00.000Z' });
    expect(alerts.at(-1)?.title).toBe('alert 6');
  });

  it('shows one alert where the usage job recorded the lower levels of one message', () => {
    const service = buildServiceSection({
      jobs: [],
      alerts: [
        { title: 'example-shop: KV writes at the limit', severity: 'critical', sentAt: '2026-12-01T09:45:00.000Z' },
        { title: 'example-shop: KV writes at the limit', severity: 'critical', sentAt: '2026-12-01T09:45:00.000Z' },
        { title: 'example-shop: KV writes at the limit', severity: 'critical', sentAt: '2026-12-01T09:45:00.000Z' },
        { title: 'example-shop: KV writes at 70%', severity: 'info', sentAt: '2026-12-01T08:00:00.000Z' },
      ],
    });
    expect(service.alerts.map((a) => a.title)).toEqual(['example-shop: KV writes at the limit', 'example-shop: KV writes at 70%']);
  });
});
