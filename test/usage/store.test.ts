// Phase 3 (#24): the usage store module. Migration 1 on a new file and on a file the base build
// (core and security only) migrated, the sample store, the export and import round trip of
// usage_samples, and the rollback SQL from the README. Plan 0008 phase 3: migration 2 (the sample
// kind), period samples, the import of a usage version 1 export, and the migration 2 rollback.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportText, parseExport } from '../../src/core/store.js';
import { MODULES } from '../../src/node/modules.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { exportDatabase, importDatabase, MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import { securityModule } from '../../src/modules/security/core/module.js';
import { usageModule } from '../../src/modules/usage/core/module.js';
import { EXPORT_TABLES, MIGRATIONS, USAGE_PERIOD_ROLLBACK_SQL, USAGE_ROLLBACK_SQL, type UsageSample } from '../../src/modules/usage/core/store-sql.js';
import { sqliteSampleStore } from '../../src/modules/usage/node/samples-store.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flarealoy-usage-store-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sample = (over: Partial<UsageSample> = {}): UsageSample => ({
  accountId: A,
  metric: 'hyperdrive.queries',
  day: '2026-12-01',
  sampledAt: '2026-12-01T10:57:31.000Z',
  dataUntil: '2026-12-01T10:54:00Z',
  used: 91204,
  limitValue: 100000,
  ...over,
});

const version = (db: DatabaseSync, name: string) => (db.prepare(`SELECT value FROM meta WHERE key = ?`).get(`schema_version.${name}`) as { value: string } | undefined)?.value;
const indexes = (db: DatabaseSync) => db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage_samples'`).all();
const hasTable = (db: DatabaseSync, name: string) => db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;
const columns = (db: DatabaseSync) => db.prepare('PRAGMA table_info(usage_samples)').all().map((c) => (c as { name: string }).name);
/** The usage module as the build before plan 0008 shipped it: migration 1 only. */
const usageV1 = {
  name: usageModule.name,
  migrations: MIGRATIONS.slice(0, 1),
  tables: { usage_samples: { ...usageModule.tables.usage_samples!, columns: EXPORT_TABLES.usage_samples.filter((c) => c !== 'kind') } },
};
/** A usage version 1 file with one sample, as the build before plan 0008 wrote it. */
function v1File(path: string): void {
  const db = openDatabase(path, { create: true, modules: [securityModule, usageV1] });
  db.prepare('INSERT INTO usage_samples (account_id, metric, day, sampled_at, data_until, used, limit_value) VALUES (?, ?, ?, ?, ?, ?, ?)').run(A, 'hyperdrive.queries', '2026-12-01', '2026-12-01T10:57:31.000Z', '2026-12-01T10:54:00Z', 91204, 100000);
  db.close();
}

describe('the usage module', () => {
  it('is registered after the security module', () => {
    expect(MODULES.map((m) => m.name)).toEqual(['security', 'usage']);
    expect(MODULES[1]).toBe(usageModule);
    expect(usageModule.migrations).toHaveLength(2);
    expect(Object.keys(usageModule.tables)).toEqual(['usage_samples']);
  });

  it('migrations 1 and 2 on a new file create usage_samples with its kind, its index and the version key', () => {
    const db = openDatabase(MEMORY);
    try {
      expect(version(db, 'usage')).toBe('2');
      expect(columns(db)).toEqual(['id', 'account_id', 'metric', 'day', 'sampled_at', 'data_until', 'used', 'limit_value', 'kind']);
      expect(indexes(db)).toEqual([{ name: 'usage_samples_account_metric_day', sql: 'CREATE INDEX usage_samples_account_metric_day ON usage_samples (account_id, metric, day)' }]);
    } finally {
      db.close();
    }
  });

  it('migration 1 on a file at the current version of the base build keeps its data', () => {
    const path = join(dir, 'flarealoy.sqlite');
    const base = openDatabase(path, { create: true, modules: [securityModule] });
    expect(version(base, 'usage')).toBeUndefined();
    accountStore(base).add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    base.prepare('INSERT INTO runs (created_at) VALUES (?)').run('2026-12-01T00:00:00Z');
    base.close();

    const db = openDatabase(path);
    try {
      expect(version(db, 'usage')).toBe('2');
      expect(hasTable(db, 'usage_samples')).toBe(true);
      expect(accountStore(db).list().map((a) => a.label)).toEqual(['Main']);
      expect(db.prepare('SELECT id, created_at FROM runs').all()).toEqual([{ id: 1, created_at: '2026-12-01T00:00:00Z' }]);
    } finally {
      db.close();
    }
  });
});

describe('usage migration 2', () => {
  it('adds kind to a version 1 file, with day for every existing row', () => {
    const path = join(dir, 'flarealoy.sqlite');
    v1File(path);
    const db = openDatabase(path);
    try {
      expect(version(db, 'usage')).toBe('2');
      expect(db.prepare('SELECT metric, day, used, limit_value, kind FROM usage_samples').all()).toEqual([{ metric: 'hyperdrive.queries', day: '2026-12-01', used: 91204, limit_value: 100000, kind: 'day' }]);
    } finally {
      db.close();
    }
  });

  it('accepts day and period only', () => {
    const db = openDatabase(MEMORY);
    try {
      const insert = (kind: string) => db.prepare("INSERT INTO usage_samples (account_id, metric, day, sampled_at, data_until, used, limit_value, kind) VALUES ('a', 'm', '2026-12-01', 's', 'd', 1, 1, ?)").run(kind);
      insert('day');
      insert('period');
      expect(() => insert('week')).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }
  });
});

describe('sqliteSampleStore', () => {
  it('writes period samples beside the day samples, and lastDay reads the day samples only', () => {
    const db = openDatabase(MEMORY);
    try {
      const samples = sqliteSampleStore(db);
      samples.add(sample({ day: '2026-11-30' }));
      samples.add(sample({ kind: 'period', day: '2026-12-01', used: 7_000_000, limitValue: 10_000_000 }));
      // 0 is no limit: Hyperdrive on Workers Paid, and the day samples of a paid account.
      samples.add(sample({ kind: 'period', day: '2026-11-23', metric: 'hyperdrive.queries', used: 2_500_000, limitValue: 0 }));
      expect(samples.lastDay(A, 'hyperdrive.queries')).toBe('2026-11-30');
      expect(db.prepare('SELECT kind, day, used, limit_value FROM usage_samples ORDER BY id').all()).toEqual([
        { kind: 'day', day: '2026-11-30', used: 91204, limit_value: 100000 },
        { kind: 'period', day: '2026-12-01', used: 7_000_000, limit_value: 10_000_000 },
        { kind: 'period', day: '2026-11-23', used: 2_500_000, limit_value: 0 },
      ]);
    } finally {
      db.close();
    }
  });

  it('adds samples, gives the newest day of an account and metric, and deletes by age', () => {
    const db = openDatabase(MEMORY);
    try {
      const samples = sqliteSampleStore(db);
      expect(samples.lastDay(A, 'hyperdrive.queries')).toBeUndefined();
      samples.add(sample({ day: '2026-11-30', sampledAt: '2026-11-30T23:45:00.000Z' }));
      samples.add(sample());
      samples.add(sample({ accountId: B, day: '2026-11-29', sampledAt: '2026-11-29T12:00:00.000Z' }));
      expect(samples.lastDay(A, 'hyperdrive.queries')).toBe('2026-12-01');
      expect(samples.lastDay(B, 'hyperdrive.queries')).toBe('2026-11-29');
      expect(samples.lastDay(A, 'kv.reads')).toBeUndefined();
      expect(db.prepare('SELECT account_id, metric, day, sampled_at, data_until, used, limit_value FROM usage_samples WHERE id = 2').get()).toEqual({
        account_id: A,
        metric: 'hyperdrive.queries',
        day: '2026-12-01',
        sampled_at: '2026-12-01T10:57:31.000Z',
        data_until: '2026-12-01T10:54:00Z',
        used: 91204,
        limit_value: 100000,
      });

      expect(samples.deleteBefore('2026-11-30T23:45:00.000Z')).toBe(1);
      expect(samples.lastDay(B, 'hyperdrive.queries')).toBeUndefined();
      expect(samples.deleteBefore('2026-12-02T00:00:00.000Z')).toBe(2);
      expect(samples.deleteBefore('2026-12-02T00:00:00.000Z')).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('export and import', () => {
  it('carry usage_samples, and the export names the usage schema version', () => {
    const db = openDatabase(MEMORY);
    let text: string;
    try {
      const samples = sqliteSampleStore(db);
      samples.add(sample());
      samples.add(sample({ accountId: B, used: 0, limitValue: 200000, kind: 'period' }));
      text = exportText(exportDatabase(db));
    } finally {
      db.close();
    }
    const data = parseExport(text, MODULES);
    expect(data.schema_versions.usage).toBe(2);
    expect(data.tables.usage_samples).toEqual([
      { id: 1, account_id: A, metric: 'hyperdrive.queries', day: '2026-12-01', sampled_at: '2026-12-01T10:57:31.000Z', data_until: '2026-12-01T10:54:00Z', used: 91204, limit_value: 100000, kind: 'day' },
      { id: 2, account_id: B, metric: 'hyperdrive.queries', day: '2026-12-01', sampled_at: '2026-12-01T10:57:31.000Z', data_until: '2026-12-01T10:54:00Z', used: 0, limit_value: 200000, kind: 'period' },
    ]);

    const copy = openDatabase(MEMORY);
    try {
      importDatabase(copy, data, MEMORY);
      expect(exportText(exportDatabase(copy))).toBe(text);
    } finally {
      copy.close();
    }
  });

  it('refuses a usage_samples row with an unknown column or a bad count', () => {
    const db = openDatabase(MEMORY);
    let data: { schema_versions: Record<string, number>; tables: Record<string, Record<string, unknown>[]> };
    try {
      sqliteSampleStore(db).add(sample());
      data = JSON.parse(exportText(exportDatabase(db)));
    } finally {
      db.close();
    }
    const row = data.tables.usage_samples![0]!;
    const bad = (change: Record<string, unknown>) => JSON.stringify({ ...data, tables: { ...data.tables, usage_samples: [{ ...row, ...change }] } });
    expect(() => parseExport(bad({ extra: 1 }), MODULES)).toThrow(/^not a flarealoy export: tables\.usage_samples\.0/);
    expect(() => parseExport(bad({ used: -1 }), MODULES)).toThrow(/^not a flarealoy export: tables\.usage_samples\.0\.used/);
    expect(() => parseExport(bad({ limit_value: -1 }), MODULES)).toThrow(/^not a flarealoy export: tables\.usage_samples\.0\.limit_value/);
    expect(() => parseExport(bad({ kind: 'week' }), MODULES)).toThrow(/^not a flarealoy export: tables\.usage_samples\.0\.kind/);
  });

  it('imports a usage version 1 export, whose samples become day samples', () => {
    const path = join(dir, 'flarealoy.sqlite');
    v1File(path);
    const old = openDatabase(path, { modules: [securityModule, usageV1] });
    let text: string;
    try {
      text = exportText(exportDatabase(old, [securityModule, usageV1]));
    } finally {
      old.close();
    }
    const data = parseExport(text, MODULES);
    expect(data.schema_versions.usage).toBe(1);
    const copy = openDatabase(MEMORY);
    try {
      importDatabase(copy, data, MEMORY);
      expect(copy.prepare('SELECT id, used, kind FROM usage_samples').all()).toEqual([{ id: 1, used: 91204, kind: 'day' }]);
    } finally {
      copy.close();
    }
  });
});

describe('the migration 2 rollback', () => {
  it('deletes the period samples and the samples with no limit, drops kind, and a usage version 1 build opens the file', () => {
    expect(USAGE_PERIOD_ROLLBACK_SQL).toBe(
      "BEGIN IMMEDIATE;\nDELETE FROM usage_samples WHERE kind = 'period' OR limit_value = 0;\nALTER TABLE usage_samples DROP COLUMN kind;\nUPDATE meta SET value = '1' WHERE key = 'schema_version.usage';\nCOMMIT;",
    );
    const path = join(dir, 'flarealoy.sqlite');
    const db = openDatabase(path, { create: true });
    const samples = sqliteSampleStore(db);
    samples.add(sample());
    samples.add(sample({ kind: 'period', used: 7_000_000, limitValue: 10_000_000 }));
    samples.add(sample({ accountId: B, used: 5, limitValue: 0 }));
    expect(() => openDatabase(path, { modules: [securityModule, usageV1] })).toThrow('the database schema is newer than this flarealoy; upgrade flarealoy');
    db.exec(USAGE_PERIOD_ROLLBACK_SQL);
    db.close();

    const old = openDatabase(path, { modules: [securityModule, usageV1] });
    try {
      expect(version(old, 'usage')).toBe('1');
      expect(columns(old)).toEqual(['id', 'account_id', 'metric', 'day', 'sampled_at', 'data_until', 'used', 'limit_value']);
      expect(old.prepare('SELECT id, account_id, used, limit_value FROM usage_samples').all()).toEqual([{ id: 1, account_id: A, used: 91204, limit_value: 100000 }]);
    } finally {
      old.close();
    }
  });
});

describe('the rollback', () => {
  /** The `node -e '<script>'` of the README rollback command. */
  function readmeScript(): string {
    const match = /node -e '([^']+)'/.exec(README.slice(README.indexOf('## Roll back the usage module')));
    if (match?.[1] === undefined) throw new Error('no node -e command in the README rollback section');
    return match[1];
  }

  it('the README holds USAGE_ROLLBACK_SQL verbatim', () => {
    expect(USAGE_ROLLBACK_SQL).toBe("BEGIN IMMEDIATE;\nDROP TABLE IF EXISTS usage_samples;\nDELETE FROM meta WHERE key = 'schema_version.usage';\nCOMMIT;");
    expect(README).toContain(USAGE_ROLLBACK_SQL);
  });

  it('the README command runs the SQL on a file with usage data, and the base build then opens it with the security data intact', () => {
    const path = join(dir, 'flarealoy.sqlite');
    const db = openDatabase(path, { create: true });
    db.prepare('INSERT INTO runs (created_at) VALUES (?)').run('2026-12-01T00:00:00Z');
    accountStore(db).add({ accountId: A, label: 'Main', plan: 'free', tokenEnv: null });
    accountStore(db).set(A, { limits: '{"hyperdrive.queries":200000}' });
    sqliteSampleStore(db).add(sample());
    db.close();

    // A build without the usage module refuses the file before the rollback.
    expect(() => openDatabase(path, { modules: [securityModule] })).toThrow('the database schema is newer than this flarealoy; upgrade flarealoy');

    const result = spawnSync(process.execPath, ['--no-warnings', '-e', readmeScript()], { input: USAGE_ROLLBACK_SQL, env: { FLAREALOY_DB: path }, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const base = openDatabase(path, { modules: [securityModule] });
    try {
      expect(hasTable(base, 'usage_samples')).toBe(false);
      expect(version(base, 'usage')).toBeUndefined();
      expect(version(base, 'security')).toBe('1');
      expect(base.prepare('SELECT id, created_at FROM runs').all()).toEqual([{ id: 1, created_at: '2026-12-01T00:00:00Z' }]);
      expect(accountStore(base).list()).toEqual([{ id: 1, accountId: A, label: 'Main', plan: 'free', limits: '{"hyperdrive.queries":200000}', tokenEnv: null, planSource: 'auto', detectedPlan: null, periodStart: null, periodEnd: null, planCheckedAt: null, planError: null }]);
    } finally {
      base.close();
    }
  });
});
