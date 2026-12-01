// The web monitor overview: the one JSON document of GET /api/overview. This file builds the
// service section (the last run of each job and the last sent alerts) and joins it with the usage
// and security sections that each module builds from its own store. overviewSchema is the
// contract of the document; the page and the tests check against it. The Node side
// (src/node/overview.ts) runs the SQL and passes the rows in.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import { securitySectionSchema, type SecuritySection } from '../modules/security/core/overview.js';
import { usageSectionSchema, type UsageSection } from '../modules/usage/core/overview.js';
import { SEVERITIES, type Severity } from './notifier.js';
import { formatInterval, type Job, type JobRun } from './scheduler.js';

/** The sent alerts the service section shows. */
export const ALERT_COUNT = 20;
/** The rows ALERTS_SQL.recent reads, so ALERT_COUNT remain after the repeats are dropped. */
export const ALERT_ROWS = 5 * ALERT_COUNT;

export const jobRunViewSchema = z.strictObject({
  job: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  status: z.enum(['ok', 'error']),
  error: z.string().nullable(),
});

export const alertViewSchema = z.strictObject({
  title: z.string(),
  severity: z.enum(SEVERITIES),
  sentAt: z.string(),
});

export const runnableJobViewSchema = z.strictObject({
  name: z.string(),
  /** The interval as formatInterval writes it: `15m`, `2h`, `1d`. */
  interval: z.string(),
});

export const serviceSectionSchema = z.strictObject({
  /** The last run of every job that has run, by job name. */
  jobs: z.array(jobRunViewSchema),
  /** The last 20 sent alerts, newest first. */
  alerts: z.array(alertViewSchema),
  /**
   * The jobs the service runs now, with their interval, in registration order. The Run now button
   * can start each of them. Empty outside the service, so no job has a known interval there.
   */
  runnable: z.array(runnableJobViewSchema),
});

export const overviewSchema = z.strictObject({
  generatedAt: z.string(),
  usage: usageSectionSchema,
  security: securitySectionSchema,
  service: serviceSectionSchema,
});

export type JobRunView = z.infer<typeof jobRunViewSchema>;
export type AlertView = z.infer<typeof alertViewSchema>;
export type RunnableJobView = z.infer<typeof runnableJobViewSchema>;
export type ServiceSection = z.infer<typeof serviceSectionSchema>;
export type Overview = z.infer<typeof overviewSchema>;

export interface ServiceOverviewInput {
  /** JOB_RUNS_SQL.list. */
  jobs: readonly JobRun[];
  /** ALERTS_SQL.recent with ALERT_ROWS, newest first. */
  alerts: readonly { title: string; severity: Severity; sentAt: string }[];
  /** The jobs of the running service; empty outside the service. */
  runnable?: readonly Pick<Job, 'name' | 'intervalMs'>[];
}

/**
 * Builds the service section. The usage job records the lower levels of one message as sent, with
 * the same title, severity and time, so rows that repeat all three count as one alert.
 */
export function buildServiceSection(input: ServiceOverviewInput): ServiceSection {
  const seen = new Set<string>();
  const alerts: AlertView[] = [];
  for (const alert of input.alerts) {
    const key = JSON.stringify([alert.title, alert.severity, alert.sentAt]);
    if (seen.has(key)) continue;
    seen.add(key);
    alerts.push({ title: alert.title, severity: alert.severity, sentAt: alert.sentAt });
    if (alerts.length === ALERT_COUNT) break;
  }
  const jobs = [...input.jobs]
    .sort((a, b) => a.job.localeCompare(b.job))
    .map((run): JobRunView => ({ job: run.job, startedAt: run.startedAt, finishedAt: run.finishedAt, status: run.status, error: run.error }));
  const runnable = (input.runnable ?? []).map((job): RunnableJobView => ({ name: job.name, interval: formatInterval(job.intervalMs) }));
  return { jobs, alerts, runnable };
}

/** Joins the three sections into the overview document. */
export function buildOverview(sections: { usage: UsageSection; security: SecuritySection; service: ServiceSection }, now: Date): Overview {
  return { generatedAt: now.toISOString(), usage: sections.usage, security: sections.security, service: sections.service };
}
