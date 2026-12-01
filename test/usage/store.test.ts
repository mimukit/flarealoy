// Phase 3 (#24): the usage store module. Migration 1 on a new file and on a file the base build
// (core and security only) migrated, the sample store, the export and import round trip of
// usage_samples, and the rollback SQL from the README.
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
import { USAGE_ROLLBACK_SQL, type UsageSample } from '../../src/modules/usage/core/store-sql.js';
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

describe('the usage module', () => {
  it('is registered after the security module', () => {
    expect(MODULES.map((m) => m.name)).toEqual(['security', 'usage']);
    expect(MODULES[1]).toBe(usageModule);
    expect(usageModule.migrations).toHaveLength(1);
    expect(Object.keys(usageModule.tables)).toEqual(['usage_samples']);
  });

  it('migration 1 on a new file creates usage_samples, its index and the version key', () => {
    const db = openDatabase(MEMORY);
    try {
      expect(version(db, 'usage')).toBe('1');
      expect(db.prepare('PRAGMA table_info(usage_samples)').all().map((c) => (c as { name: string }).name)).toEqual([
        'id',
        'account_id',
        'metric',
        'day',
        'sampled_at',
        'data_until',
        'used',
        'limit_value',
      ]);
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
      expect(version(db, 'usage')).toBe('1');
      expect(hasTable(db, 'usage_samples')).toBe(true);
      expect(accountStore(db).list().map((a) => a.label)).toEqual(['Main']);
      expect(db.prepare('SELECT id, created_at FROM runs').all()).toEqual([{ id: 1, created_at: '2026-12-01T00:00:00Z' }]);
    } finally {
      db.close();
    }
  });
});

describe('sqliteSampleStore', () => {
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
      samples.add(sample({ accountId: B, used: 0, limitValue: 200000 }));
      text = exportText(exportDatabase(db));
    } finally {
      db.close();
    }
    const data = parseExport(text, MODULES);
    expect(data.schema_versions.usage).toBe(1);
    expect(data.tables.usage_samples).toEqual([
      { id: 1, account_id: A, metric: 'hyperdrive.queries', day: '2026-12-01', sampled_at: '2026-12-01T10:57:31.000Z', data_until: '2026-12-01T10:54:00Z', used: 91204, limit_value: 100000 },
      { id: 2, account_id: B, metric: 'hyperdrive.queries', day: '2026-12-01', sampled_at: '2026-12-01T10:57:31.000Z', data_until: '2026-12-01T10:54:00Z', used: 0, limit_value: 200000 },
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
    expect(() => parseExport(bad({ limit_value: 0 }), MODULES)).toThrow(/^not a flarealoy export: tables\.usage_samples\.0\.limit_value/);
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
      expect(accountStore(base).list()).toEqual([{ id: 1, accountId: A, label: 'Main', plan: 'free', limits: '{"hyperdrive.queries":200000}', tokenEnv: null }]);
    } finally {
      base.close();
    }
  });
});
