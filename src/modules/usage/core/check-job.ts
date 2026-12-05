// The usage.check job: reads the plan of every account from its subscriptions, then the usage with
// the account's read token, writes one day sample per metric (and one period sample per metric on
// Workers Paid), sends the plan limit alerts that are due, and deletes the samples past the
// retention. A free account is measured by the UTC day, a paid one by its billing period.
// Detection sets the plan of an auto account, so the same run measures the new plan; a manual
// account keeps its plan. A plan read that fails keeps the stored plan and sends one error alert
// per episode, with no recovery alert. The first run after 00:00 UTC also reads the final total of
// the previous day. A usage read that fails sends one error alert per account, and the next read
// that works sends one recovery alert. One read is one request for each product (Workers, KV,
// Hyperdrive, D1, Durable Objects, Queues): when some of them fail, the metrics of the others are
// still stored and alerted, and the failed products count as one failed read of the account. The Node registration (src/modules/usage/node/jobs.ts)
// builds the API, the stores and the notifier.
// Core module: no Node-only API here, so a Worker can run it.
import type { Account } from '../../../core/accounts.js';
import type { PlanDetection, PlanRead } from '../../../core/plan-detect.js';
import { sendAlert, type AlertLog, type AlertMessage, type Notifier } from '../../../core/notifier.js';
import { requireRead, type Env } from '../../../core/tokens.js';
import type { UsageApi, UsageReading } from './api.js';
import { alertPeriod, evaluate, planChangeAlert, planErrorAlert, planErrorKey, usageAlert, usageErrorAlert, usageErrorKey, usageKey, usageOkAlert, usageOkKey } from './evaluate.js';
import { limitsFor, type AccountLimit } from './limits.js';
import type { SampleStore } from './store-sql.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsageJobDeps {
  accounts: {
    list(): Account[] | Promise<Account[]>;
    planDetected(accountId: string, detection: PlanDetection, checkedAt: string): void | Promise<void>;
    planFailed(accountId: string, error: string): void | Promise<void>;
  };
  env: Env;
  api: UsageApi;
  samples: SampleStore;
  alerts: AlertLog;
  /** The alert channel; undefined when none is configured (`notifierError` says why). */
  notifier: Notifier | undefined;
  notifierError?: string;
  now: () => Date;
  /** The age past which samples go, in ms. */
  retentionMs: number;
  /** Aborts when the run times out or the service stops; checked between accounts. */
  signal?: AbortSignal;
}

export interface UsageJobResult {
  /** The alerts that went out, in account order. */
  sent: AlertMessage[];
  /** One line per failed read, per alert that failed to go out, or the missing channel. */
  failures: string[];
  /** The count of samples written. */
  samples: number;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The UTC day of a time, as YYYY-MM-DD. */
const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/** One run of the usage.check job. Throws when a store fails or the signal aborts. */
export async function runUsageJob(deps: UsageJobDeps): Promise<UsageJobResult> {
  const { api, samples, alerts, notifier, signal } = deps;
  const now = deps.now();
  const midnight = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const today = dayOf(midnight);
  const yesterday = dayOf(midnight - DAY_MS);
  const sent: AlertMessage[] = [];
  const failures: string[] = [];
  let written = 0;

  /** Sends one alert, or adds the reason it did not go out to failures. True when it went out or was already sent. */
  const send = async (alert: AlertMessage, failure: string): Promise<boolean> => {
    if (notifier === undefined) {
      failures.push(`${failure}: ${deps.notifierError ?? 'no alert channel'}`);
      return false;
    }
    signal?.throwIfAborted();
    try {
      if ((await sendAlert(notifier, alerts, alert, now)) === 'sent') sent.push(alert);
      return true;
    } catch (error) {
      failures.push(`${failure}: ${message(error)}`);
      return false;
    }
  };

  /**
   * Writes the day samples of a reading and, for the period limits, the period samples. A day
   * sample of a paid account has no limit (0); a period sample holds the period start in day.
   */
  const store = async (reading: UsageReading, limits: readonly AccountLimit[], day: string) => {
    const base = { accountId: reading.accountId, sampledAt: now.toISOString(), dataUntil: reading.dataUntil };
    for (const limit of limits) {
      const metric = reading.metrics.find((m) => m.metric === limit.metric.id);
      // A metric of a failed product request is not in the reading: no sample.
      if (metric === undefined) continue;
      await samples.add({ ...base, metric: limit.metric.id, kind: 'day', day, used: metric.used, limitValue: limit.kind === 'day' ? (limit.limit ?? 0) : 0 });
      written++;
      if (limit.kind !== 'period' || metric.periodUsed === undefined) continue;
      await samples.add({ ...base, metric: limit.metric.id, kind: 'period', day: limit.periodStart.slice(0, 10), used: metric.periodUsed, limitValue: limit.limit ?? 0 });
      written++;
    }
  };

  /** A failed usage read: one failure line, and one error alert per failure episode. */
  const readFailed = async (account: Account, name: string, error: string) => {
    failures.push(`${name}: ${error}`);
    // A held key needs no channel.
    if (await alerts.has(usageErrorKey(account.accountId))) return;
    if (await send(usageErrorAlert(account, error), `${name}: error alert not sent`)) await alerts.release(usageOkKey(account.accountId));
  };

  /** Reads and stores the plan of one account; returns the account with the plan to measure. */
  const detect = async (account: Account, name: string): Promise<Account> => {
    let read: PlanRead;
    try {
      read = await api.readPlan({ accountId: account.accountId, token: requireRead(deps.env, account).value }, signal);
    } catch (error) {
      read = { error: message(error) };
    }
    signal?.throwIfAborted();
    if ('error' in read) {
      await deps.accounts.planFailed(account.accountId, read.error);
      failures.push(`${name}: plan read: ${read.error}`);
      // One error alert per failure episode: a held key needs no channel.
      if (!(await alerts.has(planErrorKey(account.accountId)))) await send(planErrorAlert(account, read.error), `${name}: plan error alert not sent`);
      return { ...account, planError: read.error };
    }
    const { detection } = read;
    await deps.accounts.planDetected(account.accountId, detection, now.toISOString());
    await alerts.release(planErrorKey(account.accountId));
    const plan = account.planSource === 'auto' ? detection.plan : account.plan;
    if (plan !== account.plan) await send(planChangeAlert(account, detection, today), `${name}: plan change alert not sent`);
    return { ...account, plan, detectedPlan: detection.plan, periodStart: detection.periodStart, periodEnd: detection.periodEnd, planCheckedAt: now.toISOString(), planError: null };
  };

  for (const stored of await deps.accounts.list()) {
    signal?.throwIfAborted();
    const name = `${stored.label} (${stored.accountId})`;
    const account = await detect(stored, name);
    const limits = limitsFor(account, now);
    if (limits.length === 0) continue;
    // Every limit of a paid account has the same period; a free account has none to read.
    const period = limits.find((l) => l.kind === 'period')?.readFrom;

    // The closing read covers only the metrics whose newest sample is from yesterday.
    const closing: AccountLimit[] = [];
    for (const limit of limits) if ((await samples.lastDay(account.accountId, limit.metric.id)) === yesterday) closing.push(limit);

    let last: UsageReading | undefined;
    let current: UsageReading;
    try {
      const token = requireRead(deps.env, account).value;
      const read = (metrics: readonly AccountLimit[], day: string, until: Date, from?: string) =>
        api.read({ accountId: account.accountId, token, metrics: metrics.map((l) => l.metric), day, until, ...(from === undefined ? {} : { period: from }) }, signal);
      // The closing read is a day read only: the period total of the current read covers it.
      if (closing.length > 0) last = await read(closing, yesterday, new Date(midnight));
      current = await read(limits, today, now, period);
    } catch (error) {
      signal?.throwIfAborted();
      if (last !== undefined) await store(last, closing, yesterday);
      await readFailed(account, name, message(error));
      continue;
    }
    // The closing sample sends no alert: its day has already reset.
    if (last !== undefined) await store(last, closing, yesterday);
    await store(current, limits, today);

    // Some product requests failed: one failed read of the account; the other metrics go on.
    const errors = [...(last?.errors ?? []), ...(current.errors ?? [])];
    if (errors.length > 0) await readFailed(account, name, [...new Set(errors)].join('; '));
    else if (await alerts.has(usageErrorKey(account.accountId))) {
      if (await send(usageOkAlert(account), `${name}: recovery alert not sent`)) await alerts.release(usageErrorKey(account.accountId));
    }

    for (const limit of limits) {
      const reading = current.metrics.find((m) => m.metric === limit.metric.id);
      if (reading === undefined) continue;
      const evaluation = evaluate(reading, limit, current.dataUntil);
      const key = alertPeriod(limit, now);
      const prefix = usageKey(account.accountId, limit.metric.id, key, '70').slice(0, -'70'.length);
      const alert = usageAlert(account, key, evaluation, await alerts.keys(prefix));
      if (alert === undefined) continue;
      const level = alert.message.dedupeKey.slice(prefix.length);
      if (!(await send(alert.message, `${name}: ${limit.metric.id} ${level} alert not sent`))) continue;
      // Every other due level counts as sent, so no lower level goes out later that day or period.
      for (const key of alert.keys) {
        if (key === alert.message.dedupeKey) continue;
        await alerts.record({ dedupeKey: key, title: alert.message.title, severity: alert.message.severity, sentAt: now.toISOString() });
      }
    }
  }

  await samples.deleteBefore(new Date(now.getTime() - deps.retentionMs).toISOString());
  return { sent, failures, samples: written };
}
