// Phase 3 (#25): the security section of the web monitor overview, built from core_zones,
// core_accounts and the runs of the security.diff job on an in-memory database with fixture rows.
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountStore } from '../../src/node/accounts-store.js';
import { readOverview } from '../../src/node/overview.js';
import { MEMORY, openDatabase } from '../../src/node/sqlite-store.js';
import { zoneStore } from '../../src/node/zones-store.js';
import { SQL } from '../../src/modules/security/core/store-sql.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const zoneId = (n: number) => String(n).padStart(32, '0');
const NOW = new Date('2026-12-01T10:00:00.000Z');

let db: DatabaseSync;
beforeEach(() => {
  db = openDatabase(MEMORY);
});
afterEach(() => db.close());

function run(at: string, zones: [zone: string, state: string, changes: number, error: string | null][]) {
  const id = (db.prepare(SQL.insertRun).get(at) as { id: number }).id;
  for (const [zone, state, changes, error] of zones) db.prepare(SQL.insertRunZone).run(id, zone, state, changes, error);
}

const security = () => readOverview(db, NOW).security;

describe('the security section', () => {
  it('is an empty list on an empty database', () => {
    expect(security()).toEqual({ zones: [] });
  });

  it('shows each zone with its account, its last state, the time of its last check and its dashboard link', () => {
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    const zones = zoneStore(db);
    zones.put({ zoneId: zoneId(1), name: 'drift.example.com', accountId: A });
    zones.put({ zoneId: zoneId(2), name: 'error.example.com', accountId: A });
    zones.put({ zoneId: zoneId(3), name: 'legacy.example.com', accountId: A });
    zones.put({ zoneId: zoneId(4), name: 'new.example.com', accountId: '' });
    zones.put({ zoneId: zoneId(5), name: 'sync.example.com', accountId: B });
    run('2026-11-30T06:00:00.000Z', [
      ['drift.example.com', 'in sync', 0, null],
      ['sync.example.com', 'drift', 2, null],
      ['other.example.net', 'not managed', 0, null],
    ]);
    run('2026-12-01T06:00:00.000Z', [
      ['drift.example.com', 'drift', 3, null],
      ['error.example.com', 'error', 0, 'HTTP 403'],
      ['legacy.example.com', 'legacy', 1, null],
      ['sync.example.com', 'in sync', 0, null],
    ]);
    expect(security().zones).toEqual([
      { name: 'drift.example.com', zoneId: zoneId(1), accountId: A, account: 'example-shop', state: 'drift', changes: 3, error: null, checkedAt: '2026-12-01T06:00:00.000Z', url: `https://dash.cloudflare.com/${A}/drift.example.com` },
      { name: 'error.example.com', zoneId: zoneId(2), accountId: A, account: 'example-shop', state: 'error', changes: 0, error: 'HTTP 403', checkedAt: '2026-12-01T06:00:00.000Z', url: `https://dash.cloudflare.com/${A}/error.example.com` },
      { name: 'legacy.example.com', zoneId: zoneId(3), accountId: A, account: 'example-shop', state: 'legacy', changes: 1, error: null, checkedAt: '2026-12-01T06:00:00.000Z', url: `https://dash.cloudflare.com/${A}/legacy.example.com` },
      { name: 'new.example.com', zoneId: zoneId(4), accountId: null, account: null, state: 'never checked', changes: null, error: null, checkedAt: null, url: null },
      // An account ID with no core_accounts row still links; the account name is unknown.
      { name: 'sync.example.com', zoneId: zoneId(5), accountId: B, account: null, state: 'in sync', changes: 0, error: null, checkedAt: '2026-12-01T06:00:00.000Z', url: `https://dash.cloudflare.com/${B}/sync.example.com` },
    ]);
  });

  it('keeps the zones when the usage module has no accounts, and the accounts when there are no zones', () => {
    zoneStore(db).put({ zoneId: zoneId(1), name: 'example.com', accountId: '' });
    let overview = readOverview(db, NOW);
    expect(overview.usage.accounts).toEqual([]);
    expect(overview.security.zones.map((z) => z.name)).toEqual(['example.com']);

    db.exec('DELETE FROM core_zones');
    accountStore(db).add({ accountId: A, label: 'example-shop', plan: 'free', tokenEnv: null });
    overview = readOverview(db, NOW);
    expect(overview.security.zones).toEqual([]);
    expect(overview.usage.accounts.map((a) => a.label)).toEqual(['example-shop']);
  });
});
