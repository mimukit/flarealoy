// The usage alert math. From one metric reading and the account's limit: the percent, the total
// projected at the 00:00 UTC reset from the rate of the last 60 minutes, and the levels reached.
// usageAlert turns the levels that are due into one message for the platform notifier; the dedupe
// keys hold the account, the metric, the UTC day and the level, so each level alerts once a day.
// Core module: no Node-only API here, so a Worker can run it.
import type { Account } from '../../../core/accounts.js';
import type { AlertMessage, Severity } from '../../../core/notifier.js';
import type { MetricReading } from './api.js';
import type { AccountLimit, MetricId, MetricRow } from './limits.js';

/** The alert levels: 70%, 90% and 100% of the limit, and a projected total at or above it. */
export type Level = '70' | '90' | '100' | 'projection';

/** The minimum share of the limit for a projection alert, against false alerts early in the day. */
const PROJECTION_MINIMUM = 0.25;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One metric of one account, measured against its limit. */
export interface Evaluation {
  metric: MetricRow;
  limit: number;
  used: number;
  /** Math.floor(used * 100 / limit). */
  percent: number;
  /** The total at 00:00 UTC if the rate of the last 60 minutes holds. */
  projected: number;
  /** Whole minutes from dataUntil to the next 00:00 UTC. */
  minutesToReset: number;
  /** The levels reached now, lowest first. */
  reached: Level[];
}

/** Measures one reading against one limit, at the time of its newest data. */
export function evaluate(reading: MetricReading, limit: AccountLimit, dataUntil: string): Evaluation {
  const at = Date.parse(dataUntil);
  const reset = (Math.floor(at / DAY_MS) + 1) * DAY_MS;
  const minutesToReset = Math.max(0, Math.floor((reset - at) / 60000));
  const used = reading.used;
  const projected = Math.round(used + (reading.last60 / 60) * minutesToReset);
  const reached: Level[] = [];
  if (used >= 0.7 * limit.limit) reached.push('70');
  if (used >= 0.9 * limit.limit) reached.push('90');
  if (used >= limit.limit) reached.push('100');
  if (projected >= limit.limit && used >= PROJECTION_MINIMUM * limit.limit) reached.push('projection');
  return { metric: limit.metric, limit: limit.limit, used, percent: Math.floor((used * 100) / limit.limit), projected, minutesToReset, reached };
}

/** The dedupe key of one level: `usage:<account-id>:<metric>:<YYYY-MM-DD>:<level>`. */
export function usageKey(accountId: string, metric: MetricId, day: string, level: Level): string {
  return `usage:${accountId}:${metric}:${day}:${level}`;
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

function levelText(label: string, e: Evaluation, level: Level): { title: string; body: string } {
  const name = e.metric.label;
  const counts = `${name} ${e.percent}% (${number(e.used)} / ${number(e.limit)}) on ${label}`;
  const resetsIn = formatDuration(e.minutesToReset);
  if (level === '100') {
    return {
      title: `${label}: ${name} at the limit`,
      // The last word of the label names the unit: queries, requests, reads, writes, deletes, lists.
      body: `${counts}. Cloudflare blocks ${name} on ${label} until 00:00 UTC, in ${resetsIn}. The count includes blocked ${name.split(' ').pop() ?? 'requests'}.`,
    };
  }
  const body = `${counts}, projected ${number(e.projected)} at 00:00 UTC. The limit resets at 00:00 UTC, in ${resetsIn}.`;
  if (level === 'projection') return { title: `${label}: ${name} projected over the limit`, body };
  return { title: `${label}: ${name} at ${e.percent}%`, body };
}

/**
 * The one message for the levels due now (reached and not in `held`), or undefined. The highest
 * due level writes it: 100 > 90 > 70 > projection. `keys` is every due key, so the caller records
 * them all and no lower level goes out later that day; the message's dedupeKey is the highest one.
 */
export function usageAlert(
  account: Pick<Account, 'accountId' | 'label'>,
  day: string,
  evaluation: Evaluation,
  held: readonly string[],
): { message: AlertMessage; keys: string[] } | undefined {
  const key = (level: Level) => usageKey(account.accountId, evaluation.metric.id, day, level);
  const due = evaluation.reached.filter((level) => !held.includes(key(level)));
  const top = RANK.find((level) => due.includes(level));
  if (top === undefined) return undefined;
  return {
    message: { ...levelText(account.label, evaluation, top), severity: SEVERITY[top], dedupeKey: key(top) },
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
