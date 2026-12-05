// Phase 4 (#24): the replay test. It runs the registered usage.check job every 15 minutes over one
// UTC day against a fake UsageApi that follows a cumulative Hyperdrive curve, and checks that the
// alerts go out early enough to act before the 100,000 limit.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UsageApi, UsageReading, UsageRequest } from '../../src/modules/usage/core/api.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { registeredJobs } from '../../src/node/jobs.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import { fakeNotifier } from '../core/fake-notifier.js';

const A = '0123456789abcdef0123456789abcdef';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY_START = Date.parse('2026-11-24T00:00:00Z');
/** Cloudflare's data runs this far behind the read time. */
const LAG = 3 * MIN;

/**
 * The cumulative Hyperdrive queries of 2026-11-24 at each hour, 0 to 24. This is not real data:
 * it is shaped from the plan's hourly facts (70% crossed in the 09:00 hour, 90% in the 12:00
 * hour, 100% in the 13:00 hour, and a final total of 116,163). The total is linear inside an hour.
 */
const CURVE = [
  0, 6000, 12000, 18500, 25000, 32000, 39000, 47000, 55000, 63000, 71000, 78000, 85000, 93000, 101000, 103000, 105000, 107000, 109000, 110500, 112000,
  113500, 114800, 115600, 116163,
];

/** The cumulative total at a time of the day. */
function total(time: number): number {
  const hours = Math.min(24, Math.max(0, (time - DAY_START) / HOUR));
  const hour = Math.min(23, Math.floor(hours));
  const from = CURVE[hour] as number;
  const to = CURVE[hour + 1] as number;
  return Math.round(from + (to - from) * (hours - hour));
}

/** The first time the curve reaches `count`, to the second. */
function reaches(count: number): number {
  for (let t = DAY_START; t <= DAY_START + 24 * HOUR; t += 1000) if (total(t) >= count) return t;
  throw new Error(`the curve never reaches ${count}`);
}

/** A fake UsageApi on the curve: the newest minute is the read time less the lag, floored to the minute. */
const curveApi: UsageApi = {
  // The account has only free subscriptions, so it stays free.
  readPlan: async () => ({ detection: { plan: 'free', periodStart: null, periodEnd: null } }),
  async read(request: UsageRequest): Promise<UsageReading> {
    const newest = Math.floor((request.until.getTime() - LAG) / MIN) * MIN;
    const used = total(newest);
    return {
      accountId: request.accountId,
      day: request.day,
      dataUntil: new Date(newest).toISOString(),
      // The other metrics stay at 0, so every alert of the replay is a Hyperdrive alert.
      metrics: request.metrics.map((m) => (m.id === 'hyperdrive.queries' ? { metric: m.id, used, last60: used - total(newest - HOUR) } : { metric: m.id, used: 0, last60: 0 })),
    };
  },
};

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(MEMORY);
  accountStore(db).add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
});
afterEach(() => db.close());

const time = (t: number | undefined) => (t === undefined ? 'never' : new Date(t).toISOString().slice(11, 16));

describe('the usage.check replay of 2026-11-24', () => {
  it('sends the first alert at least 4 hours before 100,000, and the 90% alert before it', async () => {
    const notifier = fakeNotifier();
    let now = new Date(DAY_START);
    const env = { CLOUDFLARE_API_TOKEN: 'test-token', FLAREALOY_HEARTBEAT_INTERVAL: 'off', FLAREALOY_SECURITY_DIFF_INTERVAL: 'off' };
    const job = registeredJobs({ env, db, deps: { usageApi: curveApi, notifier, now: () => now } }).find((j) => j.name === 'usage.check');
    if (job === undefined) throw new Error('no usage.check job');
    expect(job.intervalMs).toBe(15 * MIN);

    const sentAt = new Map<string, number>();
    for (let t = DAY_START; t < DAY_START + 24 * HOUR; t += job.intervalMs) {
      now = new Date(t);
      await job.run(new AbortController().signal);
      for (const message of notifier.sent) if (!sentAt.has(message.dedupeKey)) sentAt.set(message.dedupeKey, t);
    }

    const limitAt = reaches(100_000);
    const first = Math.min(...sentAt.values());
    const level = (name: string) => sentAt.get(`usage:${A}:hyperdrive.queries:2026-11-24:${name}`);
    const report = { first: time(first), projection: time(level('projection')), '70': time(level('70')), '90': time(level('90')), '100': time(level('100')), limit: time(limitAt) };
    expect(report).toEqual({ first: '04:15', projection: '04:15', '70': '10:00', '90': '12:45', '100': '14:00', limit: '13:52' });
    expect(limitAt - first).toBeGreaterThanOrEqual(4 * HOUR);
    expect(level('90')).toBeLessThan(limitAt);
  });
});
