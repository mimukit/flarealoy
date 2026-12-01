// `flarealoy job`: lists the jobs that `flarealoy run` runs, and runs one of them once now. A run
// here records its result like a run of the service, so the web monitor shows it and the service
// waits one interval from it. The command runs in its own process: it does not stop the service
// from running the same job at the same time.
import { formatInterval, runJobOnce, SchedulerError, type Job } from '../core/scheduler.js';
import { StoreError } from '../core/store.js';
import type { JobContext } from '../node/jobs.js';
import type { Io } from '../modules/security/cli/run.js';

export const JOB_USAGE = `Usage: flarealoy job <command>

Commands:
  list          Print each job that flarealoy run runs: name, interval and last run
  run <name>    Run one job once now and record the run, as the service does

The jobs and their intervals come from the same environment as flarealoy run, so a job
with its interval set to off is not listed and does not run.

Options:
  -h, --help    Show this help

Exit codes: 0 the run passed, 1 the run failed, 2 a usage error or no such job.`;

export interface JobDeps {
  /** Fakes the registered jobs use, for tests. */
  jobDeps?: JobContext['deps'];
  /** Stops a run, for tests. Default: SIGINT or SIGTERM. */
  signal?: AbortSignal;
}

/** Turns SIGINT and SIGTERM into an abort for the length of one run. */
function stopOnSignals(): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return {
    signal: controller.signal,
    release: () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    },
  };
}

export async function runJobCommand(args: string[], env: Record<string, string | undefined>, io: Io, deps: JobDeps = {}): Promise<number> {
  const [command, ...rest] = args;
  if (command === '--help' || command === '-h') {
    io.out(JOB_USAGE);
    return 0;
  }
  if (command !== 'list' && command !== 'run') {
    if (command !== undefined) io.err(`unknown job command: ${command}`);
    io.err(JOB_USAGE);
    return 2;
  }
  if (command === 'list' && rest.length > 0) {
    io.err(`job list takes no arguments, got: ${rest.join(' ')}`);
    return 2;
  }
  if (command === 'run' && rest.length !== 1) {
    io.err('job run takes one job name, such as usage.check; see flarealoy job list');
    return 2;
  }
  // A dynamic import, so node:sqlite loads only after main.ts filters its warning.
  const { openDatabase, resolveDbPath } = await import('../node/sqlite-store.js');
  const { registeredJobs } = await import('../node/jobs.js');
  const { realClock, sqliteJobRuns } = await import('../node/scheduler.js');
  let db;
  try {
    db = openDatabase(resolveDbPath(env));
  } catch (error) {
    io.err(error instanceof StoreError ? error.message : `error: ${(error as Error).message}`);
    return 2;
  }
  try {
    const jobs: Job[] = registeredJobs({ env, db, ...(deps.jobDeps === undefined ? {} : { deps: deps.jobDeps }) });
    const store = sqliteJobRuns(db);
    if (command === 'list') {
      if (jobs.length === 0) io.out('no jobs: every job interval is off');
      for (const job of jobs) {
        const last = store.last(job.name);
        const ran = last === undefined ? 'never ran' : `last ${last.status} at ${last.startedAt}`;
        io.out(`${job.name}  every ${formatInterval(job.intervalMs)}  ${ran}`);
      }
      return 0;
    }
    const name = rest[0] as string;
    const job = jobs.find((candidate) => candidate.name === name);
    if (job === undefined) {
      io.err(jobs.length === 0 ? `no job ${name}: every job interval is off` : `no job ${name}; the jobs are ${jobs.map((j) => j.name).join(', ')}`);
      return 2;
    }
    const stop = deps.signal === undefined ? stopOnSignals() : { signal: deps.signal, release: () => {} };
    try {
      const run = await runJobOnce(job, { clock: realClock, store, log: io, signal: stop.signal });
      if (run === undefined) return 1;
      return run.status === 'ok' ? 0 : 1;
    } finally {
      stop.release();
    }
  } catch (error) {
    io.err(error instanceof SchedulerError || error instanceof StoreError ? error.message : `error: ${(error as Error).message}`);
    return 2;
  } finally {
    db.close();
  }
}
