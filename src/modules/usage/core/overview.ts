// The usage section of the web monitor overview: for each account and metric, the total against
// the limit (today's total on Free, the billing period total on Workers Paid, plan 0008), the age
// of the data, the time to the reset (00:00 UTC on Free, the period end on Paid), the estimated
// overage cost on Paid, today's series, the series of the last 7 days, and the highest total of
// each of the last 90 days. A day sample's `used` is the running total of its day, so a day's
// series is its samples in time order; a paid account keeps its day series for the charts. Each
// account also carries its plan source, detected plan and period for the Settings tab. The Node
// side (src/node/overview.ts) runs OVERVIEW_SQL and passes the rows in.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import { PLAN_SOURCES, PLANS, type Account } from '../../../core/accounts.js';
import { overageCost } from './evaluate.js';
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
  /**
   * `day`: used, limit and percent count the UTC day (Free). `period`: they count the billing
   * period (Workers Paid), and the series stay day series.
   */
  kind: z.enum(['day', 'period']).default('day'),
  /** The unit of the numbers, such as `ms` or `GB-s`; `bytes` prints as kB, MB or GB; null for a count. */
  unit: z.string().nullable().default(null),
  /** A storage gauge: the newest size, with no projection. */
  gauge: z.boolean().default(false),
  /** Today's total (kind day) or the period total (kind period); 0 when no sample of it exists. A gauge: the newest size. */
  used: z.number().int().nonnegative(),
  /** The limit that applies now (the included amount on Workers Paid); null when the account has none for the metric. */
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
  /** Whole seconds to the reset, rounded up: the next 00:00 UTC, or the period end on Workers Paid. */
  resetsInSeconds: z.number().int().positive(),
  /** Workers Paid: the estimated overage cost in USD of `used` above the Cloudflare included amount; null on Free or with no limit. */
  cost: z.number().nonnegative().nullable().default(null),
  today: daySeries,
  /** The days of the 7 before today that have samples, oldest first. */
  lastDays: z.array(daySeries),
  /** The highest total of each day of the last 90 (today included) that has samples, oldest first. */
  daily: z.array(z.strictObject({ day: z.string(), used: z.number().int().nonnegative() })),
});

export const usageAccountSchema = z.strictObject({
  accountId: z.string(),
  label: z.string(),
  /** The effective plan. */
  plan: z.enum(PLANS),
  /** auto: the plan follows the detected plan; manual: the owner set it. */
  planSource: z.enum(PLAN_SOURCES).default('auto'),
  /** The plan of the last detection that worked; null before the first one. */
  detectedPlan: z.enum(PLANS).nullable().default(null),
  /** The reason the last detection failed; null after one that worked. */
  planError: z.string().nullable().default(null),
  /** The time of the last detection that worked; null before the first one, or since a change to auto. */
  planCheckedAt: z.string().nullable().default(null),
  /** The stored Workers Paid billing period; null when none is known. */
  periodStart: z.string().nullable().default(null),
  periodEnd: z.string().nullable().default(null),
  /** When the limits reset: the next 00:00 UTC on Free, the period end on Workers Paid; null in an older document. */
  resetsAt: z.string().nullable().default(null),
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
  accounts: readonly (Pick<Account, 'accountId' | 'label' | 'plan' | 'limits'> &
    Partial<Pick<Account, 'planSource' | 'detectedPlan' | 'planError' | 'planCheckedAt' | 'periodStart' | 'periodEnd'>>)[];
  /** OVERVIEW_SQL.latest. */
  latest: readonly SampleRow[];
  /** OVERVIEW_SQL.latestPeriod; default none. */
  latestPeriod?: readonly SampleRow[];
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
    // The limits of the account's plan: the day limits on Free, the period limits on Workers Paid.
    const limits = limitsFor(account, now);
    const kind = account.plan === 'paid' ? 'period' : 'day';
    const periodEnd = limits[0]?.periodEnd ?? new Date(midnight + DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const periodDay = (limits[0]?.periodStart ?? today).slice(0, 10);
    const resetsIn = kind === 'period' ? Math.ceil((Date.parse(periodEnd) - now.getTime()) / 1000) : resetsInSeconds;
    const sampled = new Set(input.latest.filter((row) => row.accountId === account.accountId).map((row) => row.metric));
    const metrics = METRICS.filter((m) => sampled.has(m.id) || limits.some((l) => l.metric.id === m.id)).map((m): UsageMetricView => {
      const limit = limits.find((l) => l.metric.id === m.id);
      const last = of(input.latest, account.accountId, m.id)[0];
      const lastPeriod = kind === 'period' ? of(input.latestPeriod ?? [], account.accountId, m.id)[0] : undefined;
      const recent = of(input.recent, account.accountId, m.id).filter((row) => row.day >= recentFrom);
      const series = (day: string) => ({
        day,
        points: recent.filter((row) => row.day === day).map((row) => ({ minute: minuteOf(day, row.dataUntil), used: row.used }))
          .sort((a, b) => a.minute - b.minute),
      });
      const days = [...new Set(recent.map((row) => row.day))].filter((day) => day < today).sort();
      const gauge = m.kind === 'gauge';
      // A period total counts only in the current period; a gauge is the newest size of today.
      const used =
        kind === 'period' && !gauge
          ? lastPeriod !== undefined && lastPeriod.day === periodDay ? lastPeriod.used : 0
          : last !== undefined && last.day === today ? last.used : 0;
      // The newest read of the metric, a day or a period sample.
      const newest = [last, lastPeriod].filter((row) => row !== undefined).sort((a, b) => b.sampledAt.localeCompare(a.sampledAt))[0];
      const max = limit?.limit ?? null;
      return {
        metric: m.id,
        label: m.label,
        kind,
        unit: m.unit ?? null,
        gauge,
        used,
        limit: max,
        overridden: limit?.overridden ?? false,
        percent: max === null ? null : Math.floor((used * 100) / max),
        state: usageState(used, max),
        sampledAt: newest?.sampledAt ?? null,
        dataUntil: newest?.dataUntil ?? null,
        stale: newest === undefined || now.getTime() - Date.parse(newest.sampledAt) > STALE_MS,
        resetsInSeconds: resetsIn,
        cost: kind === 'period' && max !== null ? overageCost(m, used) : null,
        today: series(today),
        lastDays: days.map(series),
        daily: of(input.daily, account.accountId, m.id)
          .filter((row) => row.day >= dailyFrom && row.day <= today)
          .sort((a, b) => a.day.localeCompare(b.day))
          .map((row) => ({ day: row.day, used: row.used })),
      };
    });
    return {
      accountId: account.accountId,
      label: account.label,
      plan: account.plan,
      planSource: account.planSource ?? 'auto',
      detectedPlan: account.detectedPlan ?? null,
      planError: account.planError ?? null,
      planCheckedAt: account.planCheckedAt ?? null,
      periodStart: account.periodStart ?? null,
      periodEnd: account.periodEnd ?? null,
      resetsAt: periodEnd,
      state: worst(metrics.map((m) => m.state)),
      metrics,
    };
  });
  return { accounts };
}
