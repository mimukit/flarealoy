// The platform scheduler: the job model, the interval text, and the loop that runs each job on its
// interval. The clock, the sleep, the run store and the log are ports, so a test drives the real
// loop with a fake clock. A JobTrigger lets a caller in the same process (the web monitor) ask the
// loop to run one job now, and runJobOnce runs one job outside the loop (`flarealoy job run`). The Node loop (src/node/scheduler.ts) gives the real clock, the timers
// and the stop signal; `flarealoy run` starts it.
// Core module: no Node-only API here, so a Worker can run it.

/**
 * One job: a unique name (`<module>.<job>`), its interval, and the work of one run. `run` gets a
 * signal that aborts when the run times out or the service stops; a job passes it on to its
 * network calls. The loop does not wait for a run past that point.
 */
export interface Job {
  name: string;
  intervalMs: number;
  /** The time limit of one run. Default: the interval, at most DEFAULT_JOB_TIMEOUT_MS. */
  timeoutMs?: number;
  run: (signal: AbortSignal) => Promise<void>;
}

/** How long a running job may take to finish after the service stops. */
export const STOP_GRACE_MS = 5_000;

/** The longest default time limit of one run. */
export const DEFAULT_JOB_TIMEOUT_MS = 3_600_000;

/** The time limit of one run of `job`. */
export function jobTimeout(job: Job): number {
  return job.timeoutMs ?? Math.min(job.intervalMs, DEFAULT_JOB_TIMEOUT_MS);
}

/** The last run of one job, as `core_job_runs` keeps it. Times are ISO 8601 text. */
export interface JobRun {
  job: string;
  startedAt: string;
  finishedAt: string;
  status: 'ok' | 'error';
  error: string | null;
}

/** Where the scheduler keeps the last run of each job. */
export interface JobRunStore {
  /** The last run of a job, or undefined when it never ran. */
  last(job: string): JobRun | undefined;
  /** Saves a run as the job's last run. */
  record(run: JobRun): void;
}

export interface SchedulerClock {
  now(): Date;
  /** Waits `ms` milliseconds, or less when `signal` aborts. Never rejects. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface SchedulerLog {
  out(line: string): void;
  err(line: string): void;
}

export interface SchedulerOptions {
  clock: SchedulerClock;
  store: JobRunStore;
  log: SchedulerLog;
  /**
   * Stops the loop. A job that runs when it aborts gets the abort on its own signal and
   * STOP_GRACE_MS to finish. Past that the loop stops without it and records no run, so the job
   * is due when the service starts again.
   */
  signal: AbortSignal;
  /** Run requests from outside the loop, such as the web monitor's Run now button. */
  trigger?: JobTrigger;
}

export class SchedulerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchedulerError';
  }
}

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * Parses an interval: `<n>s`, `<n>m`, `<n>h`, `<n>d`, or a plain number of seconds. Returns
 * undefined for `off`. Throws SchedulerError for anything else, or for zero.
 */
export function parseInterval(text: string, variable: string): number | undefined {
  const value = text.trim().toLowerCase();
  if (value === 'off') return undefined;
  const match = /^(\d+)([smhd]?)$/.exec(value);
  const ms = match === null ? 0 : Number(match[1]) * (UNITS[match[2] || 's'] as number);
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new SchedulerError(`${variable} must be a positive interval such as 15m, 24h or 1d, or off; got: ${text}`);
  }
  return ms;
}

/** The interval in the largest unit that divides it: 86400000 is `1d`, 90000 is `90s`. */
export function formatInterval(ms: number): string {
  for (const unit of ['d', 'h', 'm', 's']) {
    const size = UNITS[unit] as number;
    if (ms % size === 0) return `${ms / size}${unit}`;
  }
  return `${ms}ms`;
}

/**
 * The time a job is due: now when it never ran or its last start is not a valid time, else its
 * last start plus its interval.
 */
export function dueAt(job: Job, last: JobRun | undefined): number {
  const started = last === undefined ? Number.NaN : Date.parse(last.startedAt);
  return Number.isFinite(started) ? started + job.intervalMs : Number.NEGATIVE_INFINITY;
}

function checkJobs(jobs: readonly Job[]): void {
  const names = new Set<string>();
  for (const job of jobs) {
    if (names.has(job.name)) throw new SchedulerError(`two jobs have the name ${job.name}`);
    names.add(job.name);
    if (!Number.isSafeInteger(job.intervalMs) || job.intervalMs <= 0) throw new SchedulerError(`job ${job.name} has no positive interval`);
    if (job.timeoutMs !== undefined && (!Number.isSafeInteger(job.timeoutMs) || job.timeoutMs <= 0)) throw new SchedulerError(`job ${job.name} has no positive timeout`);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Outcome = { kind: 'done'; error: string | null } | { kind: 'timeout' } | { kind: 'stopped' };

/**
 * Runs one job against its time limit and the stop signal, whichever comes first. A job that
 * ignores its signal keeps running in the background; its late result is dropped.
 */
async function runWithLimits(job: Job, options: SchedulerOptions): Promise<Outcome> {
  const { clock, signal: stop } = options;
  const controller = new AbortController();
  const timer = new AbortController();
  let onStop = () => {};
  const stopped = new Promise<Outcome>((resolve) => {
    onStop = () => {
      controller.abort(new SchedulerError('the service stops'));
      void clock.sleep(STOP_GRACE_MS, timer.signal).then(() => resolve({ kind: 'stopped' }));
    };
  });
  if (stop.aborted) onStop();
  else stop.addEventListener('abort', onStop, { once: true });
  const timeoutMs = jobTimeout(job);
  const timedOut = clock.sleep(timeoutMs, timer.signal).then((): Outcome | undefined => {
    if (timer.signal.aborted) return undefined;
    controller.abort(new SchedulerError(`timed out after ${formatInterval(timeoutMs)}`));
    return { kind: 'timeout' };
  });
  const done = (async (): Promise<Outcome> => {
    try {
      await job.run(controller.signal);
      return { kind: 'done', error: null };
    } catch (caught) {
      return { kind: 'done', error: message(caught) };
    }
  })();
  try {
    const outcome = await Promise.race([done, stopped, timedOut.then((result) => result ?? done)]);
    // A job that ends with an error after the stop ended because of the stop: it counts as stopped.
    if (outcome.kind === 'done' && outcome.error !== null && stop.aborted) return { kind: 'stopped' };
    return outcome;
  } finally {
    timer.abort();
    stop.removeEventListener('abort', onStop);
  }
}

/** The last run of each job in this process, so a store that fails to save or read a run does not make a job due again at once. */
type Memory = Map<string, JobRun>;

function lastRun(job: Job, options: SchedulerOptions, memory: Memory): JobRun | undefined {
  const kept = memory.get(job.name);
  let stored: JobRun | undefined;
  try {
    stored = options.store.last(job.name);
  } catch (error) {
    options.log.err(`${options.clock.now().toISOString()} job ${job.name}: cannot read the last run: ${message(error)}`);
    return kept;
  }
  if (kept === undefined) return stored;
  if (stored === undefined) return kept;
  return dueAt(job, kept) >= dueAt(job, stored) ? kept : stored;
}

async function runOne(job: Job, options: SchedulerOptions, memory: Memory): Promise<JobRun | undefined> {
  const { clock, store, log } = options;
  const started = clock.now();
  const outcome = await runWithLimits(job, options);
  const finished = clock.now();
  const ms = finished.getTime() - started.getTime();
  if (outcome.kind === 'stopped') {
    log.err(`${finished.toISOString()} job ${job.name} stopped ${ms}ms: the service stops; the run is not recorded`);
    return undefined;
  }
  const error = outcome.kind === 'timeout' ? `timed out after ${formatInterval(jobTimeout(job))}` : outcome.error;
  const run: JobRun = {
    job: job.name,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    status: error === null ? 'ok' : 'error',
    error,
  };
  memory.set(job.name, run);
  try {
    store.record(run);
  } catch (caught) {
    log.err(`${finished.toISOString()} job ${job.name}: cannot record the run: ${message(caught)}`);
  }
  if (error === null) log.out(`${finished.toISOString()} job ${job.name} ok ${ms}ms`);
  else log.err(`${finished.toISOString()} job ${job.name} error ${ms}ms: ${error}`);
  return run;
}

/**
 * Runs one job once, now, outside the loop, and records the run like the loop does. Returns the
 * run, or undefined when the signal stopped it (then nothing is recorded). `flarealoy job run`
 * uses it. A service that runs the same job at the same time is not told: the two runs overlap.
 */
export async function runJobOnce(job: Job, options: Omit<SchedulerOptions, 'trigger'>): Promise<JobRun | undefined> {
  checkJobs([job]);
  return runOne(job, options, new Map());
}

interface Waiter {
  promise: Promise<JobRun | undefined>;
  resolve: (run: JobRun | undefined) => void;
}

function waiter(): Waiter {
  let resolve: (run: JobRun | undefined) => void = () => {};
  const promise = new Promise<JobRun | undefined>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The run requests of one scheduler loop. A caller asks for a job by name and gets a promise of
 * the run: the recorded run, or undefined when the service stopped first. A request for a job
 * that waits or runs already joins that run, so a job never runs twice at the same time. The loop
 * attaches itself when it starts and runs the requested jobs before it sleeps again.
 */
export class JobTrigger {
  #names: string[] = [];
  #pending = new Map<string, Waiter>();
  #running: { name: string; waiter: Waiter } | undefined;
  #wake: (() => void) | undefined;
  #stopped = false;

  /** The names of the jobs the attached loop runs, in registration order. Empty before the loop starts. */
  jobs(): string[] {
    return [...this.#names];
  }

  /**
   * Asks the loop to run `name` now. Throws SchedulerError for a name the loop does not run, or
   * when no loop is attached.
   */
  request(name: string): Promise<JobRun | undefined> {
    if (this.#stopped) throw new SchedulerError('the service stops');
    if (!this.#names.includes(name)) throw new SchedulerError(this.#names.length === 0 ? 'no job runs yet' : `no job ${name}; the jobs are ${this.#names.join(', ')}`);
    if (this.#running?.name === name) return this.#running.waiter.promise;
    let wait = this.#pending.get(name);
    if (wait === undefined) {
      wait = waiter();
      this.#pending.set(name, wait);
      this.#wake?.();
    }
    return wait.promise;
  }

  /** @internal The loop starts: it runs these jobs and `wake` ends its sleep. */
  attach(names: readonly string[], wake: () => void): void {
    this.#names = [...names];
    this.#wake = wake;
    this.#stopped = false;
  }

  /** @internal Sets the wake function of the next sleep. */
  setWake(wake: (() => void) | undefined): void {
    this.#wake = wake;
  }

  /** @internal True when a job waits for a run. */
  hasPending(): boolean {
    return this.#pending.size > 0;
  }

  /** @internal True when `name` waits for a run. */
  isRequested(name: string): boolean {
    return this.#pending.has(name);
  }

  /** @internal A run of `name` starts; a request now joins it. */
  started(name: string): void {
    const wait = this.#pending.get(name) ?? waiter();
    this.#pending.delete(name);
    this.#running = { name, waiter: wait };
  }

  /** @internal The run of `name` ended; every request for it gets `run`. */
  finished(name: string, run: JobRun | undefined): void {
    if (this.#running?.name !== name) return;
    this.#running.waiter.resolve(run);
    this.#running = undefined;
  }

  /** @internal The loop stops: every waiting request gets undefined, and new requests throw. */
  detach(): void {
    this.#stopped = true;
    this.#wake = undefined;
    for (const wait of this.#pending.values()) wait.resolve(undefined);
    this.#pending.clear();
    this.#running?.waiter.resolve(undefined);
    this.#running = undefined;
  }
}

/**
 * Runs every job on its interval until the signal aborts. A job that never ran, or whose last
 * start is one interval old, runs now; due jobs run one at a time in registration order. A failed
 * or timed-out job logs an error line, records the run, and waits one interval like a job that
 * passed. A store that cannot record a run logs an error line, and the loop goes on. A job that
 * `options.trigger` asks for runs at once, in registration order, and its interval starts again.
 */
export async function runScheduler(jobs: readonly Job[], options: SchedulerOptions): Promise<void> {
  checkJobs(jobs);
  const { clock, log, signal, trigger } = options;
  const list = jobs.map((job) => `${job.name} every ${formatInterval(job.intervalMs)}`).join(', ');
  log.out(`${clock.now().toISOString()} flarealoy run: ${jobs.length === 0 ? 'no jobs' : list}`);
  const memory: Memory = new Map();
  trigger?.attach(
    jobs.map((job) => job.name),
    () => {},
  );
  try {
    while (!signal.aborted) {
      const now = clock.now().getTime();
      for (const job of jobs) {
        if (signal.aborted) break;
        if (trigger?.isRequested(job.name) === true || dueAt(job, lastRun(job, options, memory)) <= now) {
          trigger?.started(job.name);
          const run = await runOne(job, options, memory);
          trigger?.finished(job.name, run);
        }
      }
      if (signal.aborted) break;
      // A request that came while a job ran: serve it before the loop sleeps.
      if (trigger?.hasPending() === true) continue;
      const next = Math.min(...jobs.map((job) => dueAt(job, lastRun(job, options, memory))));
      const sleep = clock.sleep(Math.max(0, next - clock.now().getTime()), signal);
      if (trigger === undefined) {
        await sleep;
      } else {
        // A request ends the wait at once. The sleep keeps its timer until it elapses or the
        // service stops; that is at most one interval, and the next pass starts a new sleep.
        await Promise.race([sleep, new Promise<void>((resolve) => trigger.setWake(resolve))]);
        trigger.setWake(undefined);
      }
    }
  } finally {
    trigger?.detach();
  }
  log.out(`${clock.now().toISOString()} flarealoy run: stopped`);
}
