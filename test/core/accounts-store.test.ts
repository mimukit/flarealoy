// Plan 0008 phase 2: the plan columns of core_accounts: the source, the detected plan, the period,
// the check time and the detection error, in the Node store and in export and import.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountError, planChoiceChange } from '../../src/core/accounts.js';
import { CORE_MIGRATIONS } from '../../src/core/store-sql.js';
import { parseExport } from '../../src/core/store.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { MODULES } from '../../src/node/modules.js';
import { exportDatabase, importDatabase, MEMORY, openDatabase } from '../../src/node/sqlite-store.js';

const A = '0123456789abcdef0123456789abcdef';
const PAID = { plan: 'paid', periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' } as const;
const CHECKED = '2026-12-05T10:00:00.000Z';
const NO_DETECTION = { planSource: 'auto', detectedPlan: null, periodStart: null, periodEnd: null, planCheckedAt: null, planError: null };

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(MEMORY);
});
afterEach(() => db.close());

describe('the plan columns of core_accounts', () => {
  it('a new account has source auto by default and no detection', () => {
    const added = accountStore(db).add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    expect(added).toEqual({ id: 1, accountId: A, label: 'Main', plan: 'free', limits: null, tokenEnv: null, ...NO_DETECTION });
    expect(accountStore(db).add({ accountId: 'fedcba9876543210fedcba9876543210', label: 'Side', plan: 'paid', planSource: 'manual', tokenEnv: null }).planSource).toBe('manual');
  });

  it('a detection on an auto account sets the plan, the detected plan, the period and the check time', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    accounts.planDetected(A, PAID, CHECKED);
    expect(accounts.get(A)).toMatchObject({ plan: 'paid', planSource: 'auto', detectedPlan: 'paid', periodStart: PAID.periodStart, periodEnd: PAID.periodEnd, planCheckedAt: CHECKED, planError: null });
  });

  it('a detection on a manual account keeps its plan and stores the detected plan', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', planSource: 'manual', tokenEnv: null });
    accounts.planDetected(A, PAID, CHECKED);
    expect(accounts.get(A)).toMatchObject({ plan: 'free', planSource: 'manual', detectedPlan: 'paid', periodEnd: PAID.periodEnd });
  });

  it('a failed detection keeps the plan and the period and sets the error; the next detection clears it', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    accounts.planDetected(A, PAID, CHECKED);
    accounts.planFailed(A, 'Cloudflare subscriptions answered HTTP 403');
    expect(accounts.get(A)).toMatchObject({ plan: 'paid', detectedPlan: 'paid', periodEnd: PAID.periodEnd, planCheckedAt: CHECKED, planError: 'Cloudflare subscriptions answered HTTP 403' });
    accounts.planDetected(A, { plan: 'free', periodStart: null, periodEnd: null }, '2026-12-05T10:15:00.000Z');
    expect(accounts.get(A)).toMatchObject({ plan: 'free', detectedPlan: 'free', periodEnd: null, planCheckedAt: '2026-12-05T10:15:00.000Z', planError: null });
  });

  it('set changes the plan source', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    expect(accounts.set(A, { plan: 'paid', planSource: 'manual' })).toMatchObject({ plan: 'paid', planSource: 'manual' });
    expect(accounts.set(A, { planSource: 'auto' })).toMatchObject({ plan: 'paid', planSource: 'auto' });
  });

  // Plan 0008 phase 6: the plan control of the Settings tab and `account set --plan`.
  it('a plan choice of free or paid sets source manual; auto from manual clears the check time until the next detection', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    accounts.planDetected(A, PAID, CHECKED);
    expect(planChoiceChange(accounts.get(A)!, 'free')).toEqual({ plan: 'free', planSource: 'manual' });
    accounts.set(A, planChoiceChange(accounts.get(A)!, 'free'));
    expect(accounts.get(A)).toMatchObject({ plan: 'free', planSource: 'manual', detectedPlan: 'paid', planCheckedAt: CHECKED });
    expect(planChoiceChange(accounts.get(A)!, 'auto')).toEqual({ planSource: 'auto', planCheckedAt: null });
    accounts.set(A, planChoiceChange(accounts.get(A)!, 'auto'));
    // The plan stays until the next detection.
    expect(accounts.get(A)).toMatchObject({ plan: 'free', planSource: 'auto', detectedPlan: 'paid', planCheckedAt: null });
    // Auto on an auto account changes nothing.
    accounts.planDetected(A, PAID, CHECKED);
    expect(planChoiceChange(accounts.get(A)!, 'auto')).toEqual({ planSource: 'auto' });
    expect(() => planChoiceChange(accounts.get(A)!, 'pro')).toThrow(AccountError);
  });

  it('export carries the plan columns, and import loads them back', () => {
    const accounts = accountStore(db);
    accounts.add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    accounts.planDetected(A, PAID, CHECKED);
    accounts.planFailed(A, 'boom');
    const data = exportDatabase(db);
    expect(data.tables.core_accounts).toEqual([
      { id: 1, account_id: A, label: 'Main', plan: 'paid', limits: null, token_env: null, plan_source: 'auto', detected_plan: 'paid', period_start: PAID.periodStart, period_end: PAID.periodEnd, plan_checked_at: CHECKED, plan_error: 'boom' },
    ]);
    const second = openDatabase(MEMORY);
    try {
      importDatabase(second, parseExport(JSON.stringify(data), MODULES), 'memory');
      expect(accountStore(second).list()).toEqual(accounts.list());
    } finally {
      second.close();
    }
  });

  it('an export from core version 5, without the plan columns, imports with the defaults', () => {
    const old = {
      flarealoy_export: 1,
      schema_versions: { core: 5, security: 1, usage: 1 },
      tables: { core_accounts: [{ id: 1, account_id: A, label: 'Main', plan: 'paid', limits: null, token_env: null }], core_zones: [], revisions: [], backups: [], runs: [], run_zones: [], usage_samples: [] },
    };
    importDatabase(db, parseExport(JSON.stringify(old), MODULES), 'memory');
    expect(accountStore(db).list()).toEqual([{ id: 1, accountId: A, label: 'Main', plan: 'paid', limits: null, tokenEnv: null, ...NO_DETECTION }]);
    expect(CORE_MIGRATIONS).toHaveLength(6);
  });

  it('refuses a core export older than version 5 or newer than this build', () => {
    for (const core of [4, CORE_MIGRATIONS.length + 1]) {
      const data = { flarealoy_export: 1, schema_versions: { core, security: 1, usage: 1 }, tables: { core_accounts: [], core_zones: [], revisions: [], backups: [], runs: [], run_zones: [], usage_samples: [] } };
      expect(() => importDatabase(db, parseExport(JSON.stringify(data), MODULES), 'memory')).toThrow(`the export has core schema version ${core}, but this flarealoy writes ${CORE_MIGRATIONS.length}`);
    }
  });
});
