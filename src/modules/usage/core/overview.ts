// The usage section of the web monitor overview: for each account and metric, today's total
// against the limit, the age of the data, the time to the 00:00 UTC reset, today's series, the
// series of the last 7 days, and the highest total of each of the last 90 days. A sample's `used`
// is the running total of its day, so a day's series is its samples in time order. The Node side
// (src/node/overview.ts) runs OVERVIEW_SQL and passes the rows in.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import { PLANS, type Account } from '../../../core/accounts.js';
import { limitsFor, METRICS } from './limits.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Data older than this is old: two runs of usage.check at its default 15 minutes. */
export const STALE_MS = 30 * 60 * 1000;
/** The days before today in the day series. */
export const RECENT_DAYS = 7;
/** The days in the daily maximum series, today included. */
export const DAILY_DAYS = 90;

/** `ok` under 70%, `warn` from 70% to under 100%, `over` at 100% or more, `none` with no limit. */
export const USAGE_STATES = ['ok', 'warn', 'over', 'none'] as const;
export type UsageState = (typeof USAGE_STATES)[number];

const point = z.strictObject({
  /** Minutes after 00:00 UTC of the series day, of the sample's data_until; 1440 is the next 00:00. */
  minute: z.number().int().min(0).max(1440),
  used: z.number().int().nonnegative(),
});
const daySeries = z.strictObject({ day: z.string(), points: z.array(point) });

export const usageMetricSchema = z.strictObject({
  metric: z.string(),
  label: z.string(),
  /** Today's total; 0 when no sample of today exists. */
  used: z.number().int().nonnegative(),
  /** The limit that applies now; null when the account has none for the metric. */
  limit: z.number().int().positive().nullable(),
  overridden: z.boolean(),
  /** Math.floor(used * 100 / limit); null with no limit. */
  percent: z.number().int().nonnegative().nullable(),
  state: z.enum(USAGE_STATES),
  /** The read time of the newest sample; null with no sample. */
  sampledAt: z.string().nullable(),
  /** The time of the newest data in the newest sample; null with no sample. */
  dataUntil: z.string().nullable(),
  /** True when the newest sample is older than 30 minutes, or there is none. */
  stale: z.boolean(),
  /** Whole seconds to the next 00:00 UTC, rounded up. */
  resetsInSeconds: z.number().int().positive(),
  today: daySeries,
  /** The days of the 7 before today that have samples, oldest first. */
  lastDays: z.array(daySeries),
  /** The highest total of each day of the last 90 (today included) that has samples, oldest first. */
  daily: z.array(z.strictObject({ day: z.string(), used: z.number().int().nonnegative() })),
});

export const usageAccountSchema = z.strictObject({
  accountId: z.string(),
  label: z.string(),
  plan: z.enum(PLANS),
  /** The worst state of its metrics: over > warn > ok > none. */
  state: z.enum(USAGE_STATES),
  metrics: z.array(usageMetricSchema),
});

export const usageSectionSchema = z.strictObject({ accounts: z.array(usageAccountSchema) });

export type UsageMetricView = z.infer<typeof usageMetricSchema>;
export type UsageAccountView = z.infer<typeof usageAccountSchema>;
export type UsageSection = z.infer<typeof usageSectionSchema>;

/** One sample row as OVERVIEW_SQL.latest and OVERVIEW_SQL.recent read it. */
export interface SampleRow {
  accountId: string;
  metric: string;
  day: string;
  sampledAt: string;
  dataUntil: string;
  used: number;
}

/** One row of OVERVIEW_SQL.daily. */
export interface DailyRow {
  accountId: string;
  metric: string;
  day: string;
  used: number;
}

export interface UsageOverviewInput {
  accounts: readonly Pick<Account, 'accountId' | 'label' | 'plan' | 'limits'>[];
  /** OVERVIEW_SQL.latest. */
  latest: readonly SampleRow[];
  /** OVERVIEW_SQL.recent with `usageOverviewDays(now).recentFrom`. */
  recent: readonly SampleRow[];
  /** OVERVIEW_SQL.daily with `usageOverviewDays(now).dailyFrom`. */
  daily: readonly DailyRow[];
}

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The first day of the day series and of the daily maximum series, for OVERVIEW_SQL. */
export function usageOverviewDays(now: Date): { today: string; recentFrom: string; dailyFrom: string } {
  const midnight = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return { today: dayOf(midnight), recentFrom: dayOf(midnight - RECENT_DAYS * DAY_MS), dailyFrom: dayOf(midnight - (DAILY_DAYS - 1) * DAY_MS) };
}

/** The usage state of a total against a limit. */
export function usageState(used: number, limit: number | null): UsageState {
  if (limit === null) return 'none';
  if (used >= limit) return 'over';
  if (used >= 0.7 * limit) return 'warn';
  return 'ok';
}

const RANK: readonly UsageState[] = ['none', 'ok', 'warn', 'over'];
const worst = (states: readonly UsageState[]): UsageState => states.reduce<UsageState>((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), 'none');

/** The minute of a time after 00:00 UTC of `day`, held to 0..1440. */
function minuteOf(day: string, time: string): number {
  const minutes = Math.round((Date.parse(time) - Date.parse(`${day}T00:00:00Z`)) / 60000);
  return Math.min(1440, Math.max(0, Number.isNaN(minutes) ? 0 : minutes));
}

/** Builds the usage section: every account in `input.accounts`, in that order. */
export function buildUsageSection(input: UsageOverviewInput, now: Date): UsageSection {
  const { today, recentFrom, dailyFrom } = usageOverviewDays(now);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const resetsInSeconds = Math.ceil((midnight + DAY_MS - now.getTime()) / 1000);
  const of = <T extends { accountId: string; metric: string }>(rows: readonly T[], accountId: string, metric: string) =>
    rows.filter((row) => row.accountId === accountId && row.metric === metric);

  const accounts = input.accounts.map((account): UsageAccountView => {
    // The day limits only: a paid account's limits cover its billing period, which the day view
    // does not show (plan 0008 phase 5 adds the period meters).
    const limits = limitsFor(account, now).filter((l) => l.kind === 'day');
    const sampled = new Set(input.latest.filter((row) => row.accountId === account.accountId).map((row) => row.metric));
    const metrics = METRICS.filter((m) => sampled.has(m.id) || limits.some((l) => l.metric.id === m.id)).map((m): UsageMetricView => {
      const limit = limits.find((l) => l.metric.id === m.id);
      const last = of(input.latest, account.accountId, m.id)[0];
      const recent = of(input.recent, account.accountId, m.id).filter((row) => row.day >= recentFrom);
      const series = (day: string) => ({
        day,
        points: recent.filter((row) => row.day === day).map((row) => ({ minute: minuteOf(day, row.dataUntil), used: row.used }))
          .sort((a, b) => a.minute - b.minute),
      });
      const days = [...new Set(recent.map((row) => row.day))].filter((day) => day < today).sort();
      const used = last !== undefined && last.day === today ? last.used : 0;
      const max = limit?.limit ?? null;
      return {
        metric: m.id,
        label: m.label,
        used,
        limit: max,
        overridden: limit?.overridden ?? false,
        percent: max === null ? null : Math.floor((used * 100) / max),
        state: usageState(used, max),
        sampledAt: last?.sampledAt ?? null,
        dataUntil: last?.dataUntil ?? null,
        stale: last === undefined || now.getTime() - Date.parse(last.sampledAt) > STALE_MS,
        resetsInSeconds,
        today: series(today),
        lastDays: days.map(series),
        daily: of(input.daily, account.accountId, m.id)
          .filter((row) => row.day >= dailyFrom && row.day <= today)
          .sort((a, b) => a.day.localeCompare(b.day))
          .map((row) => ({ day: row.day, used: row.used })),
      };
    });
    return { accountId: account.accountId, label: account.label, plan: account.plan, state: worst(metrics.map((m) => m.state)), metrics };
  });
  return { accounts };
}
