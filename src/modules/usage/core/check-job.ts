// The usage.check job: reads the usage of every account with the account's read token, writes one
// sample per metric, sends the plan limit alerts that are due, and deletes the samples past the
// retention. The first run after 00:00 UTC also reads the final total of the previous day. A read
// that fails sends one error alert per account, and the next read that works sends one recovery
// alert. The Node registration (src/modules/usage/node/jobs.ts) builds the API, the stores and
// the notifier.
// Core module: no Node-only API here, so a Worker can run it.
import type { Account } from '../../../core/accounts.js';
import { sendAlert, type AlertLog, type AlertMessage, type Notifier } from '../../../core/notifier.js';
import { requireRead, type Env } from '../../../core/tokens.js';
import type { UsageApi, UsageReading } from './api.js';
import { evaluate, usageAlert, usageErrorAlert, usageErrorKey, usageKey, usageOkAlert, usageOkKey } from './evaluate.js';
import { limitsFor, type AccountLimit } from './limits.js';
import type { SampleStore } from './store-sql.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsageJobDeps {
  accounts: { list(): Account[] | Promise<Account[]> };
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

  const store = async (reading: UsageReading, limits: readonly AccountLimit[], day: string) => {
    for (const limit of limits) {
      const metric = reading.metrics.find((m) => m.metric === limit.metric.id);
      await samples.add({ accountId: reading.accountId, metric: limit.metric.id, day, sampledAt: now.toISOString(), dataUntil: reading.dataUntil, used: metric?.used ?? 0, limitValue: limit.limit });
      written++;
    }
  };

  for (const account of await deps.accounts.list()) {
    const limits = limitsFor(account);
    if (limits.length === 0) continue;
    signal?.throwIfAborted();
    const name = `${account.label} (${account.accountId})`;

    // The closing read covers only the metrics whose newest sample is from yesterday.
    const closing: AccountLimit[] = [];
    for (const limit of limits) if ((await samples.lastDay(account.accountId, limit.metric.id)) === yesterday) closing.push(limit);

    let last: UsageReading | undefined;
    let current: UsageReading;
    try {
      const token = requireRead(deps.env, account).value;
      const read = (metrics: readonly AccountLimit[], day: string, until: Date) =>
        api.read({ accountId: account.accountId, token, metrics: metrics.map((l) => l.metric), day, until }, signal);
      if (closing.length > 0) last = await read(closing, yesterday, new Date(midnight));
      current = await read(limits, today, now);
    } catch (error) {
      signal?.throwIfAborted();
      if (last !== undefined) await store(last, closing, yesterday);
      failures.push(`${name}: ${message(error)}`);
      // One error alert per failure episode: a held key needs no channel.
      if (await alerts.has(usageErrorKey(account.accountId))) continue;
      if (await send(usageErrorAlert(account, message(error)), `${name}: error alert not sent`)) await alerts.release(usageOkKey(account.accountId));
      continue;
    }
    // The closing sample sends no alert: its day has already reset.
    if (last !== undefined) await store(last, closing, yesterday);
    await store(current, limits, today);

    if (await alerts.has(usageErrorKey(account.accountId))) {
      if (await send(usageOkAlert(account), `${name}: recovery alert not sent`)) await alerts.release(usageErrorKey(account.accountId));
    }

    for (const limit of limits) {
      const reading = current.metrics.find((m) => m.metric === limit.metric.id) ?? { metric: limit.metric.id, used: 0, last60: 0 };
      const evaluation = evaluate(reading, limit, current.dataUntil);
      const prefix = usageKey(account.accountId, limit.metric.id, today, '70').slice(0, -'70'.length);
      const alert = usageAlert(account, today, evaluation, await alerts.keys(prefix));
      if (alert === undefined) continue;
      const level = alert.message.dedupeKey.slice(prefix.length);
      if (!(await send(alert.message, `${name}: ${limit.metric.id} ${level} alert not sent`))) continue;
      // Every other due level counts as sent, so no lower level goes out later that day.
      for (const key of alert.keys) {
        if (key === alert.message.dedupeKey) continue;
        await alerts.record({ dedupeKey: key, title: alert.message.title, severity: alert.message.severity, sentAt: now.toISOString() });
      }
    }
  }

  await samples.deleteBefore(new Date(now.getTime() - deps.retentionMs).toISOString());
  return { sent, failures, samples: written };
}
