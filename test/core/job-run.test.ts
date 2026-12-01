// Manual job runs: the JobTrigger of the scheduler loop (the web monitor's Run now button),
// runJobOnce, and the `flarealoy job` command on a SQLite file.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli/run.js';
import { JobTrigger, runJobOnce, runScheduler, SchedulerError, type Job, type JobRun, type JobRunStore, type SchedulerClock } from '../../src/core/scheduler.js';
import { sqliteJobRuns } from '../../src/node/scheduler.js';
import { openDatabase } from '../../src/node/sqlite-store.js';

const MIN = 60_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');

/**
 * A clock whose time moves only when a test sets `t`. The loop sleep never elapses on its own: it
 * ends when the stop signal aborts, or when a run request wakes the loop.
 */
function manualClock() {
  const clock = {
    t: T0,
    sleeps: 0,
    now: () => new Date(clock.t),
    sleep: (_ms: number, signal: AbortSignal) => {
      clock.sleeps += 1;
      return new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  };
  return clock satisfies SchedulerClock;
}

function memoryRuns(initial: JobRun[] = []): JobRunStore & { rows: Map<string, JobRun> } {
  const rows = new Map(initial.map((r) => [r.job, r]));
  return { rows, last: (job) => rows.get(job), record: (r) => void rows.set(r.job, r) };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

/** Lets the loop reach its next sleep. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A run of `name` that is not due for a long time, so only a request runs the job. */
const recent = (name: string): JobRun => ({ job: name, startedAt: new Date(T0).toISOString(), finishedAt: new Date(T0).toISOString(), status: 'ok', error: null });

function counted(name: string, body: () => Promise<void> = async () => {}) {
  const value = { count: 0, job: undefined as unknown as Job };
  value.job = {
    name,
    intervalMs: 24 * 60 * MIN,
    run: async () => {
      value.count += 1;
      await body();
    },
  };
  return value;
}

describe('JobTrigger', () => {
  it('refuses a request before a loop attaches, and names the jobs for an unknown name', async () => {
    const trigger = new JobTrigger();
    expect(trigger.jobs()).toEqual([]);
    expect(() => trigger.request('usage.check')).toThrow(new SchedulerError('no job runs yet'));

    const controller = new AbortController();
    const clock = manualClock();
    const a = counted('test.a');
    const loop = runScheduler([a.job], { clock, store: memoryRuns([recent('test.a')]), log: capture().log, signal: controller.signal, trigger });
    await settle();
    expect(trigger.jobs()).toEqual(['test.a']);
    expect(() => trigger.request('test.b')).toThrow(new SchedulerError('no job test.b; the jobs are test.a'));
    controller.abort();
    await loop;
  });

  it('wakes the sleeping loop, runs the job at once, records the run, and resolves with it', async () => {
    const controller = new AbortController();
    const clock = manualClock();
    const store = memoryRuns([recent('test.a'), recent('test.b')]);
    const a = counted('test.a');
    const b = counted('test.b');
    const c = capture();
    const trigger = new JobTrigger();
    const loop = runScheduler([a.job, b.job], { clock, store, log: c.log, signal: controller.signal, trigger });
    await settle();
    expect(a.count).toBe(0);

    clock.t = T0 + 5 * MIN;
    const result = await trigger.request('test.b');
    expect(result).toEqual({ job: 'test.b', startedAt: '2026-12-01T00:05:00.000Z', finishedAt: '2026-12-01T00:05:00.000Z', status: 'ok', error: null });
    expect(store.rows.get('test.b')).toEqual(result);
    expect([a.count, b.count]).toEqual([0, 1]);
    expect(c.out).toContain('2026-12-01T00:05:00.000Z job test.b ok 0ms');

    controller.abort();
    await loop;
  });

  it('gives a failed run to the caller as an error run', async () => {
    const controller = new AbortController();
    const trigger = new JobTrigger();
    const bad = counted('test.bad', async () => {
      throw new Error('GraphQL: not authorized');
    });
    const loop = runScheduler([bad.job], { clock: manualClock(), store: memoryRuns([recent('test.bad')]), log: capture().log, signal: controller.signal, trigger });
    await settle();
    const result = await trigger.request('test.bad');
    expect(result?.status).toBe('error');
    expect(result?.error).toBe('GraphQL: not authorized');
    controller.abort();
    await loop;
  });

  it('joins requests that come while the job waits or runs, so the job runs once', async () => {
    const controller = new AbortController();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = counted('test.slow', () => gate);
    const trigger = new JobTrigger();
    const loop = runScheduler([slow.job], { clock: manualClock(), store: memoryRuns([recent('test.slow')]), log: capture().log, signal: controller.signal, trigger });
    await settle();

    const first = trigger.request('test.slow');
    const second = trigger.request('test.slow');
    expect(second).toBe(first);
    await settle();
    expect(slow.count).toBe(1);
    // The run has started: a new request joins it and does not queue a second run.
    const third = trigger.request('test.slow');
    expect(third).toBe(first);
    release();
    const [one, three] = await Promise.all([first, third]);
    expect(three).toBe(one);
    await settle();
    expect(slow.count).toBe(1);

    controller.abort();
    await loop;
  });

  it('resolves a waiting request with undefined when the service stops, and refuses new ones', async () => {
    // The running job ends without an error inside the stop grace, so its run counts and is given.
    const controller = new AbortController();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = counted('test.slow', () => gate);
    const other = counted('test.other');
    const trigger = new JobTrigger();
    const clock = manualClock();
    const loop = runScheduler([slow.job, other.job], { clock, store: memoryRuns([recent('test.slow'), recent('test.other')]), log: capture().log, signal: controller.signal, trigger });
    await settle();
    const running = trigger.request('test.slow');
    await settle();
    const waiting = trigger.request('test.other');
    controller.abort();
    release();
    await loop;
    await expect(waiting).resolves.toBeUndefined();
    await expect(running).resolves.toMatchObject({ job: 'test.slow', status: 'ok' });
    expect(other.count).toBe(0);
    expect(() => trigger.request('test.other')).toThrow(new SchedulerError('the service stops'));
  });
});

describe('runJobOnce', () => {
  it('runs one job now, records the run, and returns it', async () => {
    const store = memoryRuns();
    const c = capture();
    const a = counted('test.a', async () => {
      throw new Error('boom');
    });
    const result = await runJobOnce(a.job, { clock: manualClock(), store, log: c.log, signal: new AbortController().signal });
    expect(result).toEqual({ job: 'test.a', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', status: 'error', error: 'boom' });
    expect(store.rows.get('test.a')).toEqual(result);
    expect(c.err).toEqual(['2026-12-01T00:00:00.000Z job test.a error 0ms: boom']);
  });
});

describe('flarealoy job', () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'flarealoy-job-'));
    env = { FLAREALOY_DB: join(dir, 'flarealoy.sqlite'), FLAREALOY_SECURITY_DIFF_INTERVAL: 'off', FLAREALOY_USAGE_CHECK_INTERVAL: 'off' };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function io() {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
  }

  it('--help prints the usage and exits 0; no command prints it on stderr and exits 2', async () => {
    const help = io();
    expect(await run(['job', '--help'], env, help.io)).toBe(0);
    expect(help.out.join('\n')).toMatch(/^Usage: flarealoy job <command>/);
    const none = io();
    expect(await run(['job'], env, none.io)).toBe(2);
    expect(none.err.join('\n')).toMatch(/^Usage: flarealoy job <command>/);
  });

  it('stops with the store message when the database is missing', async () => {
    const c = io();
    expect(await run(['job', 'list'], env, c.io)).toBe(2);
    expect(c.err.join('\n')).toContain(env.FLAREALOY_DB);
  });

  it('lists the registered jobs, runs one, records the run, and lists the last run', async () => {
    expect(await run(['init'], env, io().io)).toBe(0);
    const before = io();
    expect(await run(['job', 'list'], env, before.io)).toBe(0);
    expect(before.out).toEqual(['core.heartbeat  every 1d  never ran']);

    const ran = io();
    expect(await run(['job', 'run', 'core.heartbeat'], env, ran.io)).toBe(0);
    expect(ran.out).toHaveLength(1);
    expect(ran.out[0]).toMatch(/ job core\.heartbeat ok \d+ms$/);

    const db = openDatabase(env.FLAREALOY_DB as string);
    try {
      expect(sqliteJobRuns(db).last('core.heartbeat')?.status).toBe('ok');
    } finally {
      db.close();
    }
    const after = io();
    expect(await run(['job', 'list'], env, after.io)).toBe(0);
    expect(after.out[0]).toMatch(/^core\.heartbeat {2}every 1d {2}last ok at \d{4}-\d{2}-\d{2}T/);
  });

  it('refuses a job that is not registered, and names the registered jobs', async () => {
    expect(await run(['init'], env, io().io)).toBe(0);
    const c = io();
    expect(await run(['job', 'run', 'usage.check'], env, c.io)).toBe(2);
    expect(c.err).toEqual(['no job usage.check; the jobs are core.heartbeat']);
  });

  it('refuses a wrong argument count', async () => {
    const c = io();
    expect(await run(['job', 'run'], env, c.io)).toBe(2);
    expect(c.err).toEqual(['job run takes one job name, such as usage.check; see flarealoy job list']);
  });
});
