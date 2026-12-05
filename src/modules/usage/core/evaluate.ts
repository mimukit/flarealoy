// The usage alert math. From one metric reading and the account's limit: the percent, the total
// projected at the reset from the rate of the last 60 minutes, and the levels reached. On Free the
// total is the day total and the reset is 00:00 UTC; on Workers Paid the total is the period total,
// the reset is the period end, and the estimated overage cost is the total above the included
// amount at the price per million. usageAlert turns the levels that are due into one message for
// the platform notifier; the dedupe keys hold the account, the metric, the UTC day (Free) or the
// period start (Paid), and the level, so each level alerts once a day or once a period. A storage
// gauge is the newest size against 5 GB on both plans, with no projection; its keys hold the UTC
// day on both plans, so each level alerts once a day while the size stays above it.
// Core module: no Node-only API here, so a Worker can run it.
import type { Account, Plan } from '../../../core/accounts.js';
import type { AlertMessage, Severity } from '../../../core/notifier.js';
import type { PlanDetection } from '../../../core/plan-detect.js';
import type { MetricReading } from './api.js';
import { toTime, type AccountLimit, type MetricId, type MetricRow } from './limits.js';

/** The alert levels: 70%, 90% and 100% of the limit, and a projected total at or above it. */
export type Level = '70' | '90' | '100' | 'projection';

/** The minimum share of the limit for a projection alert, against false alerts early in the day. */
const PROJECTION_MINIMUM = 0.25;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One metric of one account, measured against its limit. */
export interface Evaluation {
  metric: MetricRow;
  /** The limit of the period; null when the plan has none (no level is ever reached). */
  limit: number | null;
  /** The total of the period: the day total on Free, the period total on Workers Paid. */
  used: number;
  /** Math.floor(used * 100 / limit); null with no limit. */
  percent: number | null;
  /** The total at the reset if the rate of the last 60 minutes holds; `used` for a gauge. */
  projected: number;
  /** Whole minutes from dataUntil to the reset: the next 00:00 UTC on Free, the period end on Paid. */
  minutesToReset: number;
  /** The levels reached now, lowest first; a gauge never reaches `projection`. */
  reached: Level[];
  /** `day` on Free, `period` on Workers Paid (AccountLimit.kind). */
  kind: AccountLimit['kind'];
  /** The reset as ISO text: the next 00:00 UTC after dataUntil on Free, the period end on Paid. */
  periodEnd: string;
  /** Where the total counts from, and whether that is after the period start (AccountLimit). */
  readFrom: string;
  partial: boolean;
  /**
   * Workers Paid: the estimated overage cost in USD of `used` and of `projected`, above the
   * Cloudflare included amount at the price per million (an override changes the alerts, not the
   * bill). Null on Free and for a metric with no paid price.
   */
  cost: number | null;
  projectedCost: number | null;
}

const BYTES_PER_GB = 1_000_000_000;

/**
 * The estimated overage cost in USD on Workers Paid, or null without a price: a total above the
 * included amount at the price per million, or a gauge (bytes) above it at the GB-month price,
 * which is the cost of one month at this size.
 */
export function overageCost(metric: MetricRow, total: number): number | null {
  if (metric.paid === null) return null;
  const above = Math.max(0, total - metric.paid.included);
  if (metric.paid.pricePerGbMonth !== undefined) return (above / BYTES_PER_GB) * metric.paid.pricePerGbMonth;
  if (metric.paid.pricePerMillion !== undefined) return (above * metric.paid.pricePerMillion) / 1_000_000;
  return null;
}

/** Measures one reading against one limit, at the time of its newest data. */
export function evaluate(reading: MetricReading, limit: AccountLimit, dataUntil: string): Evaluation {
  const at = Date.parse(dataUntil);
  const paid = limit.kind === 'period';
  const reset = paid ? Date.parse(limit.periodEnd) : (Math.floor(at / DAY_MS) + 1) * DAY_MS;
  const minutesToReset = Math.max(0, Math.floor((reset - at) / 60000));
  const gauge = limit.metric.kind === 'gauge';
  // A gauge is the newest size, the same in a day read and a period read; it has no projection.
  const used = paid && !gauge ? (reading.periodUsed ?? 0) : reading.used;
  const projected = gauge ? used : Math.round(used + (reading.last60 / 60) * minutesToReset);
  const max = limit.limit;
  const reached: Level[] = [];
  if (max !== null) {
    if (used >= 0.7 * max) reached.push('70');
    if (used >= 0.9 * max) reached.push('90');
    if (used >= max) reached.push('100');
    if (!gauge && projected >= max && used >= PROJECTION_MINIMUM * max) reached.push('projection');
  }
  return {
    metric: limit.metric,
    limit: max,
    used,
    percent: max === null ? null : Math.floor((used * 100) / max),
    projected,
    minutesToReset,
    reached,
    kind: limit.kind,
    periodEnd: toTime(reset),
    readFrom: limit.readFrom,
    partial: limit.partial,
    cost: paid && max !== null ? overageCost(limit.metric, used) : null,
    projectedCost: paid && max !== null ? overageCost(limit.metric, projected) : null,
  };
}

/**
 * The dedupe key of one level: `usage:<account-id>:<metric>:<period>:<level>`. The period is the
 * UTC day (YYYY-MM-DD) on Free and the period start (ISO time) on Workers Paid: see alertPeriod.
 */
export function usageKey(accountId: string, metric: MetricId, period: string, level: Level): string {
  return `usage:${accountId}:${metric}:${period}:${level}`;
}

/**
 * The period part of the dedupe keys of a limit: the UTC day on Free, the full period start on
 * Workers Paid. The two forms differ, so a paid period that starts on the day of a Free alert
 * still alerts. A gauge uses the UTC day of `at` (the read time) on both plans, so each level
 * alerts once a day while the size stays above it.
 */
export function alertPeriod(limit: Pick<AccountLimit, 'kind' | 'periodStart' | 'metric'>, at?: Date): string {
  if (limit.metric.kind === 'gauge' && at !== undefined) return at.toISOString().slice(0, 10);
  return limit.kind === 'day' ? limit.periodStart.slice(0, 10) : limit.periodStart;
}

/** The levels from the most urgent down: the highest due level writes the message. */
const RANK: readonly Level[] = ['100', '90', '70', 'projection'];
const SEVERITY: Readonly<Record<Level, Severity>> = { '70': 'info', '90': 'warning', '100': 'critical', projection: 'warning' };

const number = (n: number) => n.toLocaleString('en-US');

/** Hours and minutes, such as `10h 32m`, or minutes only under one hour, such as `45m`. */
export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  return hours === 0 ? `${total}m` : `${hours}h ${total % 60}m`;
}

/** Days and hours from one day on, such as `17d 14h`; else formatDuration. For a billing period. */
export function formatTimeLeft(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < 24 * 60) return formatDuration(total);
  return `${Math.floor(total / (24 * 60))}d ${Math.floor((total % (24 * 60)) / 60)}h`;
}

/** US dollars with cents, such as `$1.03`; `under $0.01` for a cost above 0 that rounds to 0. */
export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.005) return 'under $0.01';
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A price per million: cents, or more digits under one cent, such as `$0.30` or `$0.001`. */
const price = (usd: number) => (usd >= 0.01 ? `$${usd.toFixed(2)}` : `$${usd}`);

/** A size in bytes, in 10^3 steps: `999 bytes`, `73.7 kB`, `12.5 MB`, `5.00 GB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${number(bytes)} bytes`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  if (bytes < BYTES_PER_GB) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / BYTES_PER_GB).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`;
}

/** A number with the metric's unit, such as `872,248 ms`, `13,000 GB-s` or `73.7 kB`. */
export function formatAmount(metric: MetricRow, n: number): string {
  if (metric.unit === 'bytes') return formatBytes(n);
  return metric.unit === undefined ? number(n) : `${number(n)} ${metric.unit}`;
}
const amount = formatAmount;

/** The title of a paid level that is not a projection. */
function paidTitle(label: string, e: Evaluation & { limit: number }, level: Level): string {
  const name = e.metric.label;
  if (level === '100') return `${label}: ${name} ${e.used > e.limit ? 'over' : 'at'} the included amount`;
  return `${label}: ${name} at ${e.percent}% of the included amount`;
}

/**
 * The text of a gauge level (storage). Free: the limit is a total with no reset. Paid: the
 * estimated cost of one month at this size, said to be an estimate.
 */
function gaugeText(label: string, e: Evaluation & { limit: number }, level: Level): { title: string; body: string } {
  const name = e.metric.label;
  if (e.kind === 'day') {
    const title = level === '100' ? `${label}: ${name} at the limit` : `${label}: ${name} at ${e.percent}%`;
    return { title, body: `${name} ${e.percent}% (${amount(e.metric, e.used)} / ${amount(e.metric, e.limit)}) on ${label}. The Free plan limit is a total, so it does not reset at 00:00 UTC.` };
  }
  const gbMonth = e.metric.paid?.pricePerGbMonth;
  const cost =
    gbMonth === undefined || e.cost === null
      ? ''
      : ` At this size, the estimated storage cost is ${formatCost(e.cost)} a month, at ${price(gbMonth)} per GB-month above the included amount. This is an estimate: Cloudflare bills the average size over the month.`;
  return { title: paidTitle(label, e, level), body: `${name} ${e.percent}% (${amount(e.metric, e.used)} / ${amount(e.metric, e.limit)} included) on ${label}.${cost}` };
}

/** The word after "blocked" for the last word of a label; null when the sentence does not fit. */
const BLOCKED: Readonly<Record<string, string | null>> = { read: 'rows', written: 'rows', duration: null };

/** The text of a paid level: it speaks of the included amount and the cost, never of a block. */
function paidText(label: string, e: Evaluation & { limit: number }, level: Level): { title: string; body: string } {
  const name = e.metric.label;
  const title = level === 'projection' ? `${label}: ${name} projected over the included amount` : paidTitle(label, e, level);
  const unit = e.metric.unit === undefined ? '' : ` ${e.metric.unit}`;
  // A metric with no paid price (an override on Hyperdrive) has no cost sentence.
  const perMillion = e.metric.paid?.pricePerMillion;
  const cost =
    perMillion === undefined || e.cost === null || e.projectedCost === null
      ? ''
      : ` The estimated overage cost is ${formatCost(e.cost)} now and ${formatCost(e.projectedCost)} at the period end, at ${price(perMillion)} per million${unit} above the included amount.`;
  const end = `${e.periodEnd.slice(0, 10)} at ${e.periodEnd.slice(11, 16)} UTC`;
  const partial = e.partial ? ` The total counts from ${e.readFrom.slice(0, 10)} only, because one read covers at most 32 days.` : '';
  const body =
    `${name} ${e.percent}% (${amount(e.metric, e.used)} / ${amount(e.metric, e.limit)} included) on ${label} this billing period, projected ${amount(e.metric, e.projected)} at the period end.` +
    `${cost} The period ends on ${end}, in ${formatTimeLeft(e.minutesToReset)}.${partial}`;
  return { title, body };
}

function levelText(label: string, e: Evaluation & { limit: number }, level: Level): { title: string; body: string } {
  if (e.metric.kind === 'gauge') return gaugeText(label, e, level);
  if (e.kind === 'period') return paidText(label, e, level);
  const name = e.metric.label;
  const counts = `${name} ${e.percent}% (${amount(e.metric, e.used)} / ${amount(e.metric, e.limit)}) on ${label}`;
  const resetsIn = formatDuration(e.minutesToReset);
  if (level === '100') {
    // The last word of the label names the unit: queries, requests, reads, writes, deletes, lists,
    // operations; `rows` for D1 and Durable Objects rows; no sentence for the duration.
    const last = name.split(' ').pop() ?? 'requests';
    const noun = Object.hasOwn(BLOCKED, last) ? (BLOCKED[last] ?? null) : last;
    return {
      title: `${label}: ${name} at the limit`,
      body: `${counts}. Cloudflare blocks ${name} on ${label} until 00:00 UTC, in ${resetsIn}.${noun === null ? '' : ` The count includes blocked ${noun}.`}`,
    };
  }
  const body = `${counts}, projected ${amount(e.metric, e.projected)} at 00:00 UTC. The limit resets at 00:00 UTC, in ${resetsIn}.`;
  if (level === 'projection') return { title: `${label}: ${name} projected over the limit`, body };
  return { title: `${label}: ${name} at ${e.percent}%`, body };
}

/**
 * The one message for the levels due now (reached and not in `held`), or undefined. The highest
 * due level writes it: 100 > 90 > 70 > projection. `keys` is every due key, so the caller records
 * them all and no lower level goes out later that day or period; the message's dedupeKey is the
 * highest one. `period` is the key part of alertPeriod.
 */
export function usageAlert(
  account: Pick<Account, 'accountId' | 'label'>,
  period: string,
  evaluation: Evaluation,
  held: readonly string[],
): { message: AlertMessage; keys: string[] } | undefined {
  const { limit } = evaluation;
  if (limit === null) return undefined;
  const key = (level: Level) => usageKey(account.accountId, evaluation.metric.id, period, level);
  const due = evaluation.reached.filter((level) => !held.includes(key(level)));
  const top = RANK.find((level) => due.includes(level));
  if (top === undefined) return undefined;
  return {
    message: { ...levelText(account.label, { ...evaluation, limit }, top), severity: SEVERITY[top], dedupeKey: key(top) },
    keys: due.map(key),
  };
}

/** The dedupe key of the read error alert of an account: `usage.error:<account-id>`. */
export function usageErrorKey(accountId: string): string {
  return `usage.error:${accountId}`;
}

/** The dedupe key of the recovery alert of an account: `usage.ok:<account-id>`. */
export function usageOkKey(accountId: string): string {
  return `usage.ok:${accountId}`;
}

/** The alert when the usage of an account cannot be read. */
export function usageErrorAlert(account: Pick<Account, 'accountId' | 'label'>, error: string): AlertMessage {
  return {
    title: `${account.label}: usage reads fail`,
    body: `flarealoy could not read the usage of ${account.label} (${account.accountId}): ${error}`,
    severity: 'warning',
    dedupeKey: usageErrorKey(account.accountId),
  };
}

/** The alert when the usage of an account can be read again after an error alert. */
export function usageOkAlert(account: Pick<Account, 'accountId' | 'label'>): AlertMessage {
  return {
    title: `${account.label}: usage reads work again`,
    body: `flarealoy reads the usage of ${account.label} (${account.accountId}) again.`,
    severity: 'info',
    dedupeKey: usageOkKey(account.accountId),
  };
}

/** The dedupe key of a plan change alert: `plan:<account-id>:<plan>:<YYYY-MM-DD>`. */
export function planKey(accountId: string, plan: Plan, day: string): string {
  return `plan:${accountId}:${plan}:${day}`;
}

/** The dedupe key of the plan read error alert of an account: `plan.error:<account-id>`. */
export function planErrorKey(accountId: string): string {
  return `plan.error:${accountId}`;
}

const PLAN_NAME: Readonly<Record<Plan, string>> = { free: 'Free', paid: 'Paid' };

/** The alert when detection changes the plan of an auto account. */
export function planChangeAlert(account: Pick<Account, 'accountId' | 'label'>, detection: PlanDetection, day: string): AlertMessage {
  const name = PLAN_NAME[detection.plan];
  const period = detection.periodStart !== null && detection.periodEnd !== null ? `, billing period ${detection.periodStart} to ${detection.periodEnd}` : '';
  const found = detection.plan === 'paid' ? `an active Workers Paid subscription${period}` : 'no active Workers Paid subscription';
  return {
    title: `${account.label}: plan changed to ${name}`,
    body: `Cloudflare lists ${found} on ${account.label} (${account.accountId}). flarealoy now measures it against the ${name} limits.`,
    severity: 'info',
    dedupeKey: planKey(account.accountId, detection.plan, day),
  };
}

/** The alert when the plan of an account cannot be read. It goes out once per error episode. */
export function planErrorAlert(account: Pick<Account, 'accountId' | 'label' | 'plan'>, error: string): AlertMessage {
  return {
    title: `${account.label}: plan reads fail`,
    body: `flarealoy could not read the plan of ${account.label} (${account.accountId}): ${error}. It keeps the stored plan, ${account.plan}.`,
    severity: 'warning',
    dedupeKey: planErrorKey(account.accountId),
  };
}
