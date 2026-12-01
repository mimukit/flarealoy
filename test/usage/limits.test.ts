// Phase 1 (#24): the usage limits table, the account limit overrides, and `--limit` specs.
import { describe, expect, it } from 'vitest';
import { AccountError } from '../../src/core/accounts.js';
import { applyLimitSpecs, limitsFor, METRIC_IDS, METRICS, parseOverrides } from '../../src/modules/usage/core/limits.js';

const HYPERDRIVE = METRICS.find((m) => m.id === 'hyperdrive.queries');

describe('the limits table', () => {
  it('has the Hyperdrive row with its source page and check date', () => {
    expect(HYPERDRIVE).toEqual({
      id: 'hyperdrive.queries',
      label: 'Hyperdrive queries',
      dataset: 'hyperdriveQueriesAdaptiveGroups',
      field: 'count',
      freeLimit: 100000,
      period: 'day',
      source: 'https://developers.cloudflare.com/hyperdrive/platform/limits/',
      checked: '2026-12-01',
    });
    expect(METRIC_IDS).toEqual(METRICS.map((m) => m.id));
    expect(METRIC_IDS).toContain('hyperdrive.queries');
  });
});

describe('limitsFor', () => {
  it('gives every metric at its Free plan limit to a free account', () => {
    const limits = limitsFor({ plan: 'free', limits: null });
    expect(limits).toHaveLength(METRICS.length);
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 100000, overridden: false });
  });

  it('applies an override to a free account', () => {
    const limits = limitsFor({ plan: 'free', limits: '{"hyperdrive.queries": 200000}' });
    expect(limits.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 200000, overridden: true });
  });

  it('gives no metric to a paid account without overrides', () => {
    expect(limitsFor({ plan: 'paid', limits: null })).toEqual([]);
    expect(limitsFor({ plan: 'paid', limits: '{}' })).toEqual([]);
  });

  it('gives a paid account only its overridden metrics', () => {
    expect(limitsFor({ plan: 'paid', limits: '{"hyperdrive.queries": 500000}' })).toEqual([{ metric: HYPERDRIVE, limit: 500000, overridden: true }]);
  });

  it('ignores unknown override keys and bad values', () => {
    expect(limitsFor({ plan: 'paid', limits: '{"nope": 5, "hyperdrive.queries": -3}' })).toEqual([]);
    const free = limitsFor({ plan: 'free', limits: '{"nope": 5, "hyperdrive.queries": 1.5}' });
    expect(free.find((l) => l.metric.id === 'hyperdrive.queries')).toEqual({ metric: HYPERDRIVE, limit: 100000, overridden: false });
  });
});

describe('parseOverrides', () => {
  it('keeps metric ids with positive safe integers only', () => {
    expect(parseOverrides(null)).toEqual({});
    expect(parseOverrides('not json')).toEqual({});
    expect(parseOverrides('[1, 2]')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 200000}')).toEqual({ 'hyperdrive.queries': 200000 });
    expect(parseOverrides('{"hyperdrive.queries": "200000"}')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 0}')).toEqual({});
    expect(parseOverrides('{"hyperdrive.queries": 9007199254740993}')).toEqual({});
    expect(parseOverrides('{"other": 1, "hyperdrive.queries": 7}')).toEqual({ 'hyperdrive.queries': 7 });
  });
});

describe('applyLimitSpecs', () => {
  it('sets a limit', () => {
    expect(applyLimitSpecs(null, ['hyperdrive.queries=200000'])).toBe('{"hyperdrive.queries":200000}');
  });

  it('removes a limit with default, and gives null when none is left', () => {
    expect(applyLimitSpecs('{"hyperdrive.queries":200000}', ['hyperdrive.queries=default'])).toBeNull();
    expect(applyLimitSpecs(null, ['hyperdrive.queries=default'])).toBeNull();
  });

  it('applies the specs in order', () => {
    expect(applyLimitSpecs(null, ['hyperdrive.queries=5', 'hyperdrive.queries=6'])).toBe('{"hyperdrive.queries":6}');
  });

  it('stops on an unknown metric id', () => {
    expect(() => applyLimitSpecs(null, ['nope=1'])).toThrow(AccountError);
    expect(() => applyLimitSpecs(null, ['nope=1'])).toThrow(/unknown metric: nope/);
  });

  it('stops on a value that is not a positive integer or default', () => {
    for (const spec of ['hyperdrive.queries=0', 'hyperdrive.queries=-1', 'hyperdrive.queries=1.5', 'hyperdrive.queries=abc', 'hyperdrive.queries=', 'hyperdrive.queries', 'hyperdrive.queries=99999999999999999999']) {
      expect(() => applyLimitSpecs(null, [spec]), spec).toThrow(AccountError);
    }
  });
});
