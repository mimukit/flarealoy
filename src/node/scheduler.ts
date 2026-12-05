// Node-only: the scheduler's real clock and timers, its run store on the SQLite database, and the
// `flarealoy run` service. The service opens the database, builds every registered job, and runs
// the core loop (src/core/scheduler.ts) until SIGTERM or SIGINT. A job that runs at the signal
// finishes first, then the service closes the database and exits 0. With FLAREALOY_WEB_PIN set, the
// service also starts the web monitor (src/node/web.ts) and closes it at the stop signal, before the
// database closes. The web monitor's Run now button reaches the loop through one JobTrigger.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { JOB_RUNS_SQL } from '../core/job-runs-sql.js';
import { JobTrigger, runScheduler, SchedulerError, type Job, type JobRun, type JobRunStore, type SchedulerClock, type SchedulerLog } from '../core/scheduler.js';
import { StoreError } from '../core/store.js';
import { accountStore } from './accounts-store.js';
import { registeredJobs, type JobContext } from './jobs.js';
import { overviewProvider, type RunnableJobs } from './overview.js';
import { loadPageTemplate, pageRenderer, webAssetDirs } from './page.js';
import { openDatabase, resolveDbPath } from './sqlite-store.js';
import { startWebServer, webConfig, type OverviewProvider, type PageRenderer, type WebServer } from './web.js';

/** setTimeout holds at most this many milliseconds; a longer wait wakes early and the loop sleeps again. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export const realClock: SchedulerClock = {
  now: () => new Date(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(ms, MAX_TIMEOUT_MS));
      signal.addEventListener('abort', done, { once: true });
    }),
};

type Row = Record<string, SQLInputValue>;

/** The run store on the core_job_runs table. */
export function sqliteJobRuns(db: DatabaseSync): JobRunStore {
  const last = db.prepare(JOB_RUNS_SQL.last);
  const record = db.prepare(JOB_RUNS_SQL.record);
  return {
    last(job) {
      const row = last.get(job) as Row | undefined;
      if (row === undefined) return undefined;
      return {
        job: row.job as string,
        startedAt: row.started_at as string,
        finishedAt: row.finished_at as string,
        status: row.status as JobRun['status'],
        error: (row.error as string | null) ?? null,
      };
    },
    record(run) {
      record.run(run.job, run.startedAt, run.finishedAt, run.status, run.error);
    },
  };
}

export interface ServiceOptions {
  /** Stops the service. Default: SIGTERM or SIGINT. */
  signal?: AbortSignal;
  /** Default: the real clock. */
  clock?: SchedulerClock;
  /** Extra jobs after the registered ones, for tests. */
  extraJobs?: (db: DatabaseSync) => Job[];
  /** Fakes the registered jobs use, for tests. */
  jobDeps?: JobContext['deps'];
  /** Web server seams, for tests. */
  web?: {
    /** Default: 0.0.0.0. */
    host?: string;
    /** Overrides FLAREALOY_WEB_PORT; 0 picks a free port. */
    port?: number;
    /** Default: the clock's now. */
    now?: () => Date;
    /** Default: the overview of the database (src/node/overview.ts). */
    overview?: OverviewProvider;
    /** Called with the bound port once the server listens. */
    onListening?: (port: number) => void;
  };
}

/** Turns SIGTERM and SIGINT into an abort, and logs the signal once. */
function stopOnSignals(log: SchedulerLog): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const onSignal = (name: NodeJS.Signals) => {
    if (controller.signal.aborted) return;
    log.out(`${new Date().toISOString()} flarealoy run: ${name}, stopping; a running job gets 5s to finish`);
    controller.abort();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  return {
    signal: controller.signal,
    release: () => {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
    },
  };
}

/**
 * The page and the asset folders of the web server, with the template read once. A missing
 * template is logged and the server shows its placeholder page, because the jobs matter more.
 */
function webPage(db: DatabaseSync, log: SchedulerLog, clock: SchedulerClock, runnable: () => RunnableJobs): { page?: PageRenderer; assetsDir?: string[] } {
  try {
    const assetsDir = webAssetDirs();
    return { page: pageRenderer(db, loadPageTemplate(assetsDir), runnable), assetsDir };
  } catch (error) {
    log.err(`${clock.now().toISOString()} flarealoy web: cannot read the page files (${(error as Error).message}); the page shows a placeholder`);
    return {};
  }
}

/** `flarealoy run`: returns the exit code once the service stops. */
export async function runService(env: Record<string, string | undefined>, log: SchedulerLog, options: ServiceOptions = {}): Promise<number> {
  const web = webConfig(env);
  if (web.kind === 'error') {
    log.err(web.message);
    return 2;
  }
  const clock = options.clock ?? realClock;
  const path = resolveDbPath(env);
  let db: DatabaseSync;
  try {
    db = openDatabase(path, { create: true });
  } catch (error) {
    log.err(error instanceof StoreError ? error.message : `error: ${(error as Error).message}`);
    return 2;
  }
  const stop = options.signal === undefined ? stopOnSignals(log) : { signal: options.signal, release: () => {} };
  let server: WebServer | undefined;
  try {
    const trigger = new JobTrigger();
    const jobs = [...registeredJobs({ env, db, ...(options.jobDeps === undefined ? {} : { deps: options.jobDeps }) }), ...(options.extraJobs?.(db) ?? [])];
    if (web.kind === 'off') {
      log.out(`${clock.now().toISOString()} flarealoy run: web page off; set FLAREALOY_WEB_PIN to turn it on`);
    } else {
      // The jobs the loop runs now (empty before it starts), with the interval of each for the page.
      const runnable = (): RunnableJobs => {
        const names = new Set(trigger.jobs());
        return jobs.filter((job) => names.has(job.name));
      };
      const page = webPage(db, log, clock, runnable);
      server = await startWebServer({
        pin: web.pin,
        port: options.web?.port ?? web.port,
        log,
        now: options.web?.now ?? (() => clock.now()),
        ...(options.web?.host === undefined ? {} : { host: options.web.host }),
        overview: options.web?.overview ?? overviewProvider(db, runnable),
        jobs: trigger,
        accounts: accountStore(db),
        ...page,
      });
      if (server !== undefined) {
        options.web?.onListening?.(server.port);
        // Stop serving at the signal, while a running job still gets its grace time.
        const running = server;
        stop.signal.addEventListener('abort', () => void running.close(), { once: true });
      }
    }
    await runScheduler(jobs, { clock, store: sqliteJobRuns(db), log, signal: stop.signal, trigger });
    return 0;
  } catch (error) {
    log.err(error instanceof SchedulerError || error instanceof StoreError ? error.message : `error: ${(error as Error).message}`);
    return 2;
  } finally {
    await server?.close();
    stop.release();
    db.close();
  }
}
