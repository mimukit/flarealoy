// Plan detection: the Workers plan of an account from its GET /accounts/{id}/subscriptions answer.
// An account is paid when one subscription has rate_plan.id `workers_paid` in a paid state; every
// other answer that lists subscriptions makes it free. The usage API adapter
// (src/modules/usage/node/api.ts) reads the answer; the usage.check job stores the result.
// Core module: no Node-only API here, so a Worker can run it.
import type { Plan } from './accounts.js';

/** The subscriptions of one account in the Cloudflare API, read with the account's read token. */
export function subscriptionsUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/subscriptions`;
}

/** The rate plan of Workers Paid. */
export const WORKERS_PAID = 'workers_paid';

/** The subscription states that count as paid. Cancelled, Failed and Expired count as free. */
export const PAID_STATES = ['Paid', 'Provisioned', 'Trial', 'AwaitingPayment'] as const;

/** The detected plan, and the billing period of the Workers Paid subscription (ISO text, or null). */
export interface PlanDetection {
  plan: Plan;
  periodStart: string | null;
  periodEnd: string | null;
}

/** One plan read: the detected plan, or the reason there is none. */
export type PlanRead = { detection: PlanDetection } | { error: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The first `errors[].message` of a Cloudflare answer, or undefined. */
function firstError(json: Record<string, unknown>): string | undefined {
  const errors = json.errors;
  return Array.isArray(errors) ? (text(record(errors[0])?.message) ?? undefined) : undefined;
}

/** Parses a subscriptions answer. An answer that is not a success or has no result list is an error. */
export function parseSubscriptions(json: unknown): PlanRead {
  const body = record(json);
  if (body?.success === false) {
    const message = firstError(body);
    return { error: message === undefined ? 'unexpected subscriptions response: not a success' : `Cloudflare: ${message}` };
  }
  const result = body?.result;
  if (!Array.isArray(result)) return { error: 'unexpected subscriptions response: no result list' };
  const paid = result.map(record).find((s) => record(s?.rate_plan)?.id === WORKERS_PAID && (PAID_STATES as readonly unknown[]).includes(s?.state));
  if (paid === undefined) return { detection: { plan: 'free', periodStart: null, periodEnd: null } };
  return { detection: { plan: 'paid', periodStart: text(paid.current_period_start), periodEnd: text(paid.current_period_end) } };
}
