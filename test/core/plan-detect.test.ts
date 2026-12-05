// Plan 0008 phase 2: the parser of a GET /accounts/{id}/subscriptions answer. The fixtures are
// recorded answers with example IDs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAID_STATES, parseSubscriptions } from '../../src/core/plan-detect.js';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

/** The workers_paid fixture with the Workers Paid subscription in another state. */
function workersPaidIn(state: string): unknown {
  const json = fixture('subscriptions-workers-paid.json') as { result: { rate_plan: { id: string }; state: string }[] };
  for (const s of json.result) if (s.rate_plan.id === 'workers_paid') s.state = state;
  return json;
}

const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };

describe('parseSubscriptions', () => {
  it.each(['Paid', 'Provisioned', 'Trial', 'AwaitingPayment'])('a workers_paid subscription in state %s is paid, with its period', (state) => {
    expect(parseSubscriptions(workersPaidIn(state))).toEqual({ detection: { plan: 'paid', ...PERIOD } });
  });

  it('counts exactly the four paid states', () => {
    expect([...PAID_STATES]).toEqual(['Paid', 'Provisioned', 'Trial', 'AwaitingPayment']);
  });

  it.each(['Cancelled', 'Failed', 'Expired'])('a workers_paid subscription in state %s is free, with no period', (state) => {
    expect(parseSubscriptions(workersPaidIn(state))).toEqual({ detection: { plan: 'free', periodStart: null, periodEnd: null } });
  });

  it('the recorded Cancelled answer is free', () => {
    expect(parseSubscriptions(fixture('subscriptions-cancelled.json'))).toEqual({ detection: { plan: 'free', periodStart: null, periodEnd: null } });
  });

  it('an account with only free, r2_paid and teams_free subscriptions is free', () => {
    expect(parseSubscriptions(fixture('subscriptions-free.json'))).toEqual({ detection: { plan: 'free', periodStart: null, periodEnd: null } });
  });

  it('an empty subscription list is free', () => {
    expect(parseSubscriptions({ success: true, errors: [], messages: [], result: [] })).toEqual({ detection: { plan: 'free', periodStart: null, periodEnd: null } });
  });

  it('a paid subscription wins over a cancelled one, and a missing period is null', () => {
    const json = { success: true, result: [{ state: 'Cancelled', rate_plan: { id: 'workers_paid' } }, { state: 'Trial', rate_plan: { id: 'workers_paid' } }] };
    expect(parseSubscriptions(json)).toEqual({ detection: { plan: 'paid', periodStart: null, periodEnd: null } });
  });

  it('an answer that is not a success, or has no result list, is an error with the first error message', () => {
    expect(parseSubscriptions(fixture('subscriptions-403.json'))).toEqual({ error: 'Cloudflare: Unauthorized to access requested resource' });
    expect(parseSubscriptions({ success: true, result: null })).toEqual({ error: 'unexpected subscriptions response: no result list' });
    expect(parseSubscriptions('nope')).toEqual({ error: 'unexpected subscriptions response: no result list' });
    expect(parseSubscriptions({ success: false, errors: [] })).toEqual({ error: 'unexpected subscriptions response: not a success' });
  });
});
