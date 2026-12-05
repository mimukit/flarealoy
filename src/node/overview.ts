// Node-only: reads the web monitor overview from the one flarealoy database (node:sqlite). It runs
// the overview SQL of the core and of each module, and passes the rows to the pure builders
// (src/core/overview.ts and each module's core/overview.ts). runService gives overviewProvider to
// the web server for GET /api/overview.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ALERTS_SQL } from '../core/alerts-sql.js';
import { JOB_RUNS_SQL } from '../core/job-runs-sql.js';
import type { Severity } from '../core/notifier.js';
import { ALERT_ROWS, buildOverview, buildServiceSection, type Overview } from '../core/overview.js';
import type { Job, JobRun } from '../core/scheduler.js';
import { buildSecuritySection } from '../modules/security/core/overview.js';
import { OVERVIEW_SQL as SECURITY_OVERVIEW_SQL } from '../modules/security/core/store-sql.js';
import { buildUsageSection, usageOverviewDays, type SampleRow } from '../modules/usage/core/overview.js';
import { OVERVIEW_SQL as USAGE_OVERVIEW_SQL } from '../modules/usage/core/store-sql.js';
import { accountStore } from './accounts-store.js';
import type { OverviewProvider } from './web.js';
import { zoneStore } from './zones-store.js';

type Row = Record<string, SQLInputValue>;

const toSample = (row: Row): SampleRow => ({
  accountId: row.account_id as string,
  metric: row.metric as string,
  day: row.day as string,
  sampledAt: row.sampled_at as string,
  dataUntil: row.data_until as string,
  used: Number(row.used),
});

/** The jobs of the running service, which the Run now button can start, with their interval. */
export type RunnableJobs = readonly Pick<Job, 'name' | 'intervalMs'>[];

/** The overview document of the database at `now`. `runnable` holds the jobs the Run now button can start. */
export function readOverview(db: DatabaseSync, now: Date, runnable: RunnableJobs = []): Overview {
  const all = (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as Row[];
  const accounts = accountStore(db).list();
  const days = usageOverviewDays(now);

  const usage = buildUsageSection(
    {
      accounts,
      latest: all(USAGE_OVERVIEW_SQL.latest).map(toSample),
      latestPeriod: all(USAGE_OVERVIEW_SQL.latestPeriod).map(toSample),
      recent: all(USAGE_OVERVIEW_SQL.recent, days.recentFrom).map(toSample),
      daily: all(USAGE_OVERVIEW_SQL.daily, days.dailyFrom).map((row) => ({
        accountId: row.account_id as string,
        metric: row.metric as string,
        day: row.day as string,
        used: Number(row.used),
      })),
    },
    now,
  );

  const security = buildSecuritySection({
    zones: zoneStore(db).list(),
    accounts,
    states: all(SECURITY_OVERVIEW_SQL.lastZoneStates).map((row) => ({
      zone: row.zone as string,
      state: row.state as string,
      changes: Number(row.changes),
      error: (row.error as string | null) ?? null,
      createdAt: row.created_at as string,
    })),
  });

  const service = buildServiceSection({
    jobs: all(JOB_RUNS_SQL.list).map(
      (row): JobRun => ({
        job: row.job as string,
        startedAt: row.started_at as string,
        finishedAt: row.finished_at as string,
        status: row.status as JobRun['status'],
        error: (row.error as string | null) ?? null,
      }),
    ),
    alerts: all(ALERTS_SQL.recent, ALERT_ROWS).map((row) => ({ title: row.title as string, severity: row.severity as Severity, sentAt: row.sent_at as string })),
    runnable,
  });

  return buildOverview({ usage, security, service }, now);
}

/** The web server's overview source on an open database. The caller owns the handle. */
export function overviewProvider(db: DatabaseSync, runnable: () => RunnableJobs = () => []): OverviewProvider {
  return (now) => readOverview(db, now, runnable());
}
