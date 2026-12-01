// Node-only: the usage module's scheduled jobs. usage.check reads the usage of every account on
// FLAREALOY_USAGE_CHECK_INTERVAL (default 15m; `off` drops it), sends the plan limit alerts
// through the configured channel, deletes the samples older than FLAREALOY_USAGE_RETENTION
// (default 90d), and after a run without failures sends a GET to FLAREALOY_USAGE_HEARTBEAT_URL,
// so a push monitor sees that the service runs. src/node/jobs.ts registers it.
import type { DatabaseSync } from 'node:sqlite';
import { NotifierConfigError, type Notifier } from '../../../core/notifier.js';
import { parseInterval, SchedulerError, type Job } from '../../../core/scheduler.js';
import { accountStore } from '../../../node/accounts-store.js';
import { sqliteAlertLog } from '../../../node/alert-log.js';
import type { Fetch } from '../../../node/ntfy.js';
import type { UsageApi } from '../core/api.js';
import { runUsageJob } from '../core/check-job.js';
import { fetchUsageApi } from './api.js';
import { sqliteSampleStore } from './samples-store.js';

/** The default interval of usage.check. */
export const USAGE_CHECK_DEFAULT = '15m';

/** The default age past which usage.check deletes samples. */
export const USAGE_RETENTION_DEFAULT = '90d';

/** The time limit of the heartbeat GET. */
export const HEARTBEAT_TIMEOUT_MS = 10_000;

/** What a test replaces: the usage API, the alert channel, the fetch, and the clock. */
export interface UsageJobDeps {
  usageApi?: UsageApi;
  notifier?: Notifier;
  /** The fetch of the usage API, the heartbeat GET and the ntfy channel. */
  fetch?: Fetch;
  now?: () => Date;
}

type Env = Record<string, string | undefined>;

const value = (env: Env, variable: string, fallback: string) => {
  const text = env[variable];
  return text === undefined || text === '' ? fallback : text;
};

/** The alert channel, or the reason there is none. Other errors throw. */
async function channel(env: Env, deps: UsageJobDeps): Promise<{ notifier?: Notifier; error?: string }> {
  if (deps.notifier !== undefined) return { notifier: deps.notifier };
  const { notifierFromEnv } = await import('../../../node/notifiers.js');
  try {
    return { notifier: notifierFromEnv(env, deps.fetch) };
  } catch (error) {
    if (error instanceof NotifierConfigError) return { error: error.message };
    throw error;
  }
}

/** The heartbeat URL, or undefined when the variable is not set. The error never holds the value: a push URL holds a secret. */
function heartbeatUrl(env: Env): URL | undefined {
  const text = env.FLAREALOY_USAGE_HEARTBEAT_URL;
  if (text === undefined || text === '') return undefined;
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new SchedulerError('FLAREALOY_USAGE_HEARTBEAT_URL must be an http or https URL');
  }
  return url;
}

/** Sends the heartbeat GET. Throws an error that names the host only, never the URL. */
async function heartbeat(url: URL, fetch: Fetch, signal: AbortSignal): Promise<void> {
  const failed = `the heartbeat GET to ${url.host}`;
  const timeout = AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url.href, { method: 'GET', signal: AbortSignal.any([signal, timeout]) });
    await response.body?.cancel();
  } catch (error) {
    signal.throwIfAborted();
    const reason = error instanceof Error && error.name === 'TimeoutError' ? `no answer within ${HEARTBEAT_TIMEOUT_MS} ms` : error instanceof Error ? error.message : String(error);
    throw new Error(`${failed} failed: ${reason.split(url.href).join(url.host).split(url.search).join('')}`);
  }
  if (!response.ok) throw new Error(`${failed} answered HTTP ${response.status}`);
}

/**
 * The usage jobs on an open database. A run of usage.check fails (an error run line) when a read
 * fails, an alert cannot go out, or the heartbeat GET fails; the samples of every account that
 * could be read are written first, and the heartbeat goes out only after a run without failures.
 * Throws SchedulerError for a bad variable, also the retention when the job is off.
 */
export function usageJobs(env: Env, db: DatabaseSync, deps: UsageJobDeps = {}): Job[] {
  const retention = value(env, 'FLAREALOY_USAGE_RETENTION', USAGE_RETENTION_DEFAULT);
  const retentionMs = parseInterval(retention, 'FLAREALOY_USAGE_RETENTION');
  if (retentionMs === undefined) throw new SchedulerError(`FLAREALOY_USAGE_RETENTION must be a period such as 30d or 90d; got: ${retention}`);
  const url = heartbeatUrl(env);
  const intervalMs = parseInterval(value(env, 'FLAREALOY_USAGE_CHECK_INTERVAL', USAGE_CHECK_DEFAULT), 'FLAREALOY_USAGE_CHECK_INTERVAL');
  if (intervalMs === undefined) return [];
  const now = deps.now ?? (() => new Date());
  const fetch = deps.fetch ?? globalThis.fetch;
  return [
    {
      name: 'usage.check',
      intervalMs,
      run: async (signal) => {
        const { notifier, error } = await channel(env, deps);
        // The stores share the service's handle: never close it here.
        const result = await runUsageJob({
          accounts: accountStore(db),
          env,
          api: deps.usageApi ?? fetchUsageApi(fetch),
          samples: sqliteSampleStore(db),
          alerts: sqliteAlertLog(db),
          notifier,
          ...(error === undefined ? {} : { notifierError: error }),
          now,
          retentionMs,
          signal,
        });
        if (result.failures.length > 0) throw new Error(result.failures.join('; '));
        if (url !== undefined) await heartbeat(url, fetch, signal);
      },
    },
  ];
}
