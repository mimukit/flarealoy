// The core inventory, version 1: the Cloudflare accounts. Each account has its Cloudflare account
// ID, a label, the plan (free or paid), optional limit overrides as JSON (the usage plan defines
// their shape), and the variable that holds its read token (null means CLOUDFLARE_API_TOKEN).
// Plan 0008 adds the plan source (auto: the usage.check job sets the plan from the detected one;
// manual: the owner sets it), the detected plan, its billing period, and the detection state.
// The Node adapter (src/node/accounts-store.ts) runs ACCOUNT_SQL on node:sqlite.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import type { PlanDetection } from './plan-detect.js';
import type { StoreTable } from './store.js';
import { READ_TOKEN } from './tokens.js';

export const PLANS = ['free', 'paid'] as const;
export type Plan = (typeof PLANS)[number];

/** Where the plan comes from: auto follows the detected plan, manual keeps the plan the owner set. */
export const PLAN_SOURCES = ['auto', 'manual'] as const;
export type PlanSource = (typeof PLAN_SOURCES)[number];

export interface Account {
  id: number;
  accountId: string;
  label: string;
  plan: Plan;
  /** The limit overrides as JSON text; null when the account uses the plan limits. */
  limits: string | null;
  /** The variable that holds the read token; null means CLOUDFLARE_API_TOKEN. */
  tokenEnv: string | null;
  planSource: PlanSource;
  /** The plan of the last detection that worked; null before the first one. */
  detectedPlan: Plan | null;
  /** The billing period of the Workers Paid subscription, as ISO text; null when none is known. */
  periodStart: string | null;
  periodEnd: string | null;
  /** ISO time of the last detection that worked. */
  planCheckedAt: string | null;
  /** The reason the last detection failed; null after one that worked. */
  planError: string | null;
}

export interface NewAccount {
  accountId: string;
  label: string;
  plan: Plan;
  /** Default: auto. */
  planSource?: PlanSource;
  tokenEnv: string | null;
}

/** The fields `account set` changes; an absent field stays as it is. */
export interface AccountChange {
  label?: string;
  plan?: Plan;
  planSource?: PlanSource;
  tokenEnv?: string | null;
  /** The limit overrides as JSON text; null removes every override. */
  limits?: string | null;
  /** Null after a change to auto, so the Settings tab says the plan is detected on the next check. */
  planCheckedAt?: string | null;
}

/** A wrong account argument or a missing account. The CLI prints the message and exits 2. */
export class AccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountError';
  }
}

/** The accounts table as the store sees it. */
export interface AccountStore {
  list(): Account[];
  get(accountId: string): Account | undefined;
  add(account: NewAccount): Account;
  set(accountId: string, change: AccountChange): Account;
  remove(accountId: string): void;
  /** Stores a detection that worked and clears the error; an auto account also takes its plan. */
  planDetected(accountId: string, detection: PlanDetection, checkedAt: string): void;
  /** Stores the reason a detection failed; the plan and the period stay. */
  planFailed(accountId: string, error: string): void;
}

const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const VARIABLE = /^[A-Z_][A-Z0-9_]*$/;

/** A Cloudflare account ID: 32 lowercase hex characters. */
export function checkAccountId(value: string): string {
  if (!ACCOUNT_ID.test(value)) throw new AccountError(`not a Cloudflare account ID: ${value}; it has 32 lowercase hex characters`);
  return value;
}

export function checkLabel(value: string): string {
  const label = value.trim();
  if (label === '') throw new AccountError('the label is empty');
  return label;
}

/**
 * The --plan value: auto goes back to detection and keeps the stored plan; free or paid sets the
 * plan by hand (source manual).
 */
export function checkPlanChoice(value: string): { plan?: Plan; planSource: PlanSource } {
  if (value === 'auto') return { planSource: 'auto' };
  if (!(PLANS as readonly string[]).includes(value)) throw new AccountError(`the plan is auto, free or paid, got: ${value}`);
  return { plan: value as Plan, planSource: 'manual' };
}

/**
 * The change of a plan choice (`account set --plan` and the Settings tab of the web page). A change
 * from manual to auto clears the check time, so the Settings tab says "Detects on the next check"
 * until usage.check runs; the plan stays until then. Throws AccountError for a bad value.
 */
export function planChoiceChange(current: Pick<Account, 'planSource'>, value: string): AccountChange {
  const choice = checkPlanChoice(value);
  if (choice.planSource === 'auto' && current.planSource !== 'auto') return { planSource: 'auto', planCheckedAt: null };
  return choice;
}

/**
 * The variable name for --token-env. CLOUDFLARE_API_TOKEN gives null, because null means that
 * variable; this is also how `account set` goes back to the default token.
 */
export function checkTokenEnv(value: string): string | null {
  if (!VARIABLE.test(value)) throw new AccountError(`not an environment variable name: ${value}`);
  return value === READ_TOKEN ? null : value;
}

/** The variable that holds the read token of an account. */
export function tokenVariable(account: Pick<Account, 'tokenEnv'>): string {
  return account.tokenEnv ?? READ_TOKEN;
}

/**
 * The core_accounts table in the export: its columns in order and the schema of one row. The plan
 * columns of core migration 6 have defaults, so a row of a core version 5 export loads.
 */
export const ACCOUNTS_TABLE: StoreTable = {
  columns: ['id', 'account_id', 'label', 'plan', 'limits', 'token_env', 'plan_source', 'detected_plan', 'period_start', 'period_end', 'plan_checked_at', 'plan_error'],
  row: z.strictObject({
    id: z.number().int().positive(),
    account_id: z.string().regex(ACCOUNT_ID),
    label: z.string().min(1),
    plan: z.enum(PLANS),
    limits: z.string().nullable(),
    token_env: z.string().regex(VARIABLE).nullable(),
    plan_source: z.enum(PLAN_SOURCES).default('auto'),
    detected_plan: z.enum(PLANS).nullable().default(null),
    period_start: z.string().nullable().default(null),
    period_end: z.string().nullable().default(null),
    plan_checked_at: z.string().nullable().default(null),
    plan_error: z.string().nullable().default(null),
  }),
};

/** The core migration that creates core_accounts. CORE_MIGRATIONS lists it. */
export const ACCOUNTS_MIGRATION = `
CREATE TABLE core_accounts (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'paid')),
  limits TEXT CHECK (limits IS NULL OR json_valid(limits)),
  token_env TEXT
);
`;

/** The core migration that adds the plan source, the detected plan and the period (plan 0008). */
export const ACCOUNTS_PLAN_MIGRATION = `
ALTER TABLE core_accounts ADD COLUMN plan_source TEXT NOT NULL DEFAULT 'auto' CHECK (plan_source IN ('auto', 'manual'));
ALTER TABLE core_accounts ADD COLUMN detected_plan TEXT CHECK (detected_plan IS NULL OR detected_plan IN ('free', 'paid'));
ALTER TABLE core_accounts ADD COLUMN period_start TEXT;
ALTER TABLE core_accounts ADD COLUMN period_end TEXT;
ALTER TABLE core_accounts ADD COLUMN plan_checked_at TEXT;
ALTER TABLE core_accounts ADD COLUMN plan_error TEXT;
`;

const COLUMNS = 'id, account_id, label, plan, limits, token_env, plan_source, detected_plan, period_start, period_end, plan_checked_at, plan_error';

export const ACCOUNT_SQL = {
  list: `SELECT ${COLUMNS} FROM core_accounts ORDER BY id`,
  get: `SELECT ${COLUMNS} FROM core_accounts WHERE account_id = ?`,
  insert: `INSERT INTO core_accounts (account_id, label, plan, plan_source, token_env) VALUES (?, ?, ?, ?, ?)`,
  update: `UPDATE core_accounts SET label = ?, plan = ?, plan_source = ?, limits = ?, token_env = ?, plan_checked_at = ? WHERE account_id = ?`,
  remove: `DELETE FROM core_accounts WHERE account_id = ?`,
  /** The plan follows the detected one only while the stored source is auto. */
  planDetected: `UPDATE core_accounts SET plan = CASE WHEN plan_source = 'auto' THEN ? ELSE plan END, detected_plan = ?, period_start = ?, period_end = ?, plan_checked_at = ?, plan_error = NULL WHERE account_id = ?`,
  planFailed: `UPDATE core_accounts SET plan_error = ? WHERE account_id = ?`,
} as const;
