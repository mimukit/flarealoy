// Phase 1 (#24): the alert math. From one reading and one limit: the percent, the projected total
// at 00:00 UTC, the levels reached, and the one message for the levels that are due.
import { describe, expect, it } from 'vitest';
import {
  evaluate,
  formatDuration,
  usageAlert,
  usageErrorAlert,
  usageErrorKey,
  usageKey,
  usageOkAlert,
  usageOkKey,
  type Level,
} from '../../src/modules/usage/core/evaluate.js';
import { limitsFor, type AccountLimit } from '../../src/modules/usage/core/limits.js';

const ACCOUNT = { accountId: '0123456789abcdef0123456789abcdef', label: 'Example' };
const DAY = '2026-12-01';
const FREE = limitsFor({ plan: 'free', limits: null }).find((l) => l.metric.id === 'hyperdrive.queries') as AccountLimit;
const KEY = (level: Level, day = DAY) => usageKey(ACCOUNT.accountId, 'hyperdrive.queries', day, level);

/** Evaluates a Hyperdrive reading against the Free plan limit. */
function at(used: number, last60: number, dataUntil: string, limit: AccountLimit = FREE) {
  return evaluate({ metric: 'hyperdrive.queries', used, last60 }, limit, dataUntil);
}

describe('evaluate', () => {
  it('reaches no level under 70%', () => {
    const evaluation = at(69999, 0, '2026-12-01T12:00:00Z');
    expect(evaluation).toMatchObject({ limit: 100000, used: 69999, percent: 69, projected: 69999, minutesToReset: 720, reached: [] });
    expect(usageAlert(ACCOUNT, DAY, evaluation, [])).toBeUndefined();
  });

  it('reaches 70 at 70%', () => {
    expect(at(70000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70']);
  });

  it('reaches 70 and 90 at 90%', () => {
    expect(at(90000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70', '90']);
  });

  it('reaches every level at the limit and over it', () => {
    expect(at(100000, 0, '2026-12-01T12:00:00Z').reached).toEqual(['70', '90', '100', 'projection']);
    const over = at(150000, 0, '2026-12-01T12:00:00Z');
    expect(over.percent).toBe(150);
    expect(over.reached).toEqual(['70', '90', '100', 'projection']);
  });

  it('projects the total at 00:00 UTC from the rate of the last 60 minutes', () => {
    // 10h 32m to the reset at 10,000 an hour.
    const evaluation = at(31000, 10000, '2026-12-01T13:28:00Z');
    expect(evaluation.minutesToReset).toBe(632);
    expect(evaluation.projected).toBe(Math.round(31000 + (10000 / 60) * 632));
    expect(evaluation.reached).toEqual(['projection']);
  });

  it('reaches projection when the projected total is exactly the limit', () => {
    // 600 minutes to the reset at 100 a minute.
    expect(at(40000, 6000, '2026-12-01T14:00:00Z')).toMatchObject({ projected: 100000, reached: ['projection'] });
    expect(at(40000, 5999, '2026-12-01T14:00:00Z').reached).toEqual([]);
  });

  it('reaches no projection under 25% of the limit', () => {
    expect(at(24999, 30000, '2026-12-01T06:00:00Z')).toMatchObject({ reached: [] });
    expect(at(24999, 30000, '2026-12-01T06:00:00Z').projected).toBeGreaterThan(100000);
    expect(at(25000, 30000, '2026-12-01T06:00:00Z').reached).toEqual(['projection']);
  });

  it('uses the account override of a paid account', () => {
    expect(limitsFor({ plan: 'paid', limits: null })).toEqual([]);
    const [paid] = limitsFor({ plan: 'paid', limits: '{"hyperdrive.queries": 200000}' });
    const evaluation = at(150000, 0, '2026-12-01T12:00:00Z', paid);
    expect(evaluation).toMatchObject({ limit: 200000, percent: 75, reached: ['70'] });
  });
});

describe('the 00:00 UTC boundary', () => {
  it('counts the minutes to the next 00:00 UTC from dataUntil', () => {
    expect(at(0, 0, '2026-12-01T23:59:00Z').minutesToReset).toBe(1);
    expect(at(0, 0, '2026-12-01T23:59:30.500Z').minutesToReset).toBe(0);
    expect(at(0, 0, '2026-12-02T00:00:00Z').minutesToReset).toBe(1440);
  });

  it('projects nothing more just before the reset', () => {
    expect(at(60000, 60000, '2026-12-01T23:59:30Z')).toMatchObject({ projected: 60000, reached: [] });
  });

  it('puts the day in the key, so a new day alerts again', () => {
    expect(usageKey(ACCOUNT.accountId, 'hyperdrive.queries', '2026-12-01', '90')).toBe('usage:0123456789abcdef0123456789abcdef:hyperdrive.queries:2026-12-01:90');
    const evaluation = at(70000, 0, '2026-12-02T08:00:00Z');
    const alert = usageAlert(ACCOUNT, '2026-12-02', evaluation, [KEY('70', '2026-12-01')]);
    expect(alert?.keys).toEqual([KEY('70', '2026-12-02')]);
    expect(usageAlert(ACCOUNT, '2026-12-02', evaluation, [KEY('70', '2026-12-02')])).toBeUndefined();
  });
});

describe('usageAlert', () => {
  it('sends 70 as info with the projection in the body', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(70000, 0, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70')],
      message: {
        title: 'Example: Hyperdrive queries at 70%',
        body: 'Hyperdrive queries 70% (70,000 / 100,000) on Example, projected 70,000 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'info',
        dedupeKey: KEY('70'),
      },
    });
  });

  it('sends one message with the highest level when several are due, and returns every due key', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(91204, 600, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70'), KEY('90')],
      message: {
        title: 'Example: Hyperdrive queries at 91%',
        body: 'Hyperdrive queries 91% (91,204 / 100,000) on Example, projected 97,524 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'warning',
        dedupeKey: KEY('90'),
      },
    });
  });

  it('skips held keys', () => {
    const evaluation = at(91204, 600, '2026-12-01T13:28:00Z');
    expect(usageAlert(ACCOUNT, DAY, evaluation, [KEY('70')])?.keys).toEqual([KEY('90')]);
    expect(usageAlert(ACCOUNT, DAY, evaluation, [KEY('70'), KEY('90')])).toBeUndefined();
  });

  it('sends 100 as critical with the block text', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(100512, 0, '2026-12-01T13:55:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('70'), KEY('90'), KEY('100'), KEY('projection')],
      message: {
        title: 'Example: Hyperdrive queries at the limit',
        body: 'Hyperdrive queries 100% (100,512 / 100,000) on Example. Cloudflare blocks Hyperdrive queries on Example until 00:00 UTC, in 10h 5m. The count includes blocked queries.',
        severity: 'critical',
        dedupeKey: KEY('100'),
      },
    });
  });

  it('keeps the metric name as the table writes it, and names its unit in the block text', () => {
    const kvWrites = limitsFor({ plan: 'free', limits: null }).find((l) => l.metric.id === 'kv.writes');
    if (kvWrites === undefined) throw new Error('no kv.writes row');
    const evaluation = evaluate({ metric: 'kv.writes', used: 1000, last60: 0 }, kvWrites, '2026-12-01T13:55:00Z');
    expect(usageAlert(ACCOUNT, DAY, evaluation, [])?.message.body).toBe(
      'KV writes 100% (1,000 / 1,000) on Example. Cloudflare blocks KV writes on Example until 00:00 UTC, in 10h 5m. The count includes blocked writes.',
    );
  });

  it('sends the projection as a warning', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(31000, 10000, '2026-12-01T13:28:00Z'), []);
    expect(alert).toEqual({
      keys: [KEY('projection')],
      message: {
        title: 'Example: Hyperdrive queries projected over the limit',
        body: 'Hyperdrive queries 31% (31,000 / 100,000) on Example, projected 136,333 at 00:00 UTC. The limit resets at 00:00 UTC, in 10h 32m.',
        severity: 'warning',
        dedupeKey: KEY('projection'),
      },
    });
  });

  it('ranks 70 above the projection', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(75000, 6000, '2026-12-01T13:28:00Z'), []);
    expect(alert?.keys).toEqual([KEY('70'), KEY('projection')]);
    expect(alert?.message).toMatchObject({ title: 'Example: Hyperdrive queries at 75%', severity: 'info', dedupeKey: KEY('70') });
  });

  it('sends a projection that becomes due after the 70 alert went out', () => {
    const alert = usageAlert(ACCOUNT, DAY, at(75000, 6000, '2026-12-01T13:28:00Z'), [KEY('70')]);
    expect(alert?.keys).toEqual([KEY('projection')]);
    expect(alert?.message.title).toBe('Example: Hyperdrive queries projected over the limit');
  });
});

describe('the error alerts', () => {
  it('keys one error and one recovery per account', () => {
    expect(usageErrorKey(ACCOUNT.accountId)).toBe('usage.error:0123456789abcdef0123456789abcdef');
    expect(usageOkKey(ACCOUNT.accountId)).toBe('usage.ok:0123456789abcdef0123456789abcdef');
  });

  it('says that the reads fail, and that they work again', () => {
    expect(usageErrorAlert(ACCOUNT, 'GraphQL: not authorized')).toEqual({
      title: 'Example: usage reads fail',
      body: 'flarealoy could not read the usage of Example (0123456789abcdef0123456789abcdef): GraphQL: not authorized',
      severity: 'warning',
      dedupeKey: usageErrorKey(ACCOUNT.accountId),
    });
    expect(usageOkAlert(ACCOUNT)).toEqual({
      title: 'Example: usage reads work again',
      body: 'flarealoy reads the usage of Example (0123456789abcdef0123456789abcdef) again.',
      severity: 'info',
      dedupeKey: usageOkKey(ACCOUNT.accountId),
    });
  });
});

describe('formatDuration', () => {
  it('gives hours and minutes, or minutes only', () => {
    expect(formatDuration(632)).toBe('10h 32m');
    expect(formatDuration(605)).toBe('10h 5m');
    expect(formatDuration(60)).toBe('1h 0m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(0)).toBe('0m');
  });
});
