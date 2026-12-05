// flarealoy account add|list|set|remove on a database file, and core_accounts in export and import.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli/run.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const NO_DETECTION = { plan_source: 'auto', detected_plan: null, period_start: null, period_end: null, plan_checked_at: null, plan_error: null };

let dir: string;
let db: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flarealoy-accounts-'));
  db = join(dir, 'flarealoy.sqlite');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function cli(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { FLAREALOY_DB: db }, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('flarealoy account', () => {
  it('add, list, set and remove; list prints the plan, its source and the token variable', async () => {
    expect((await cli('init')).code).toBe(0);
    expect(await cli('account', 'list')).toEqual({ code: 0, out: 'no accounts', err: '' });
    expect(await cli('account', 'add', A, '--label', 'Main', '--plan', 'free')).toEqual({ code: 0, out: `added account ${A} (free manual, reads CLOUDFLARE_API_TOKEN)`, err: '' });
    expect(await cli('account', 'add', B, '--label', 'Client work', '--plan', 'paid', '--token-env', 'CLIENT_TOKEN')).toEqual({ code: 0, out: `added account ${B} (paid manual, reads CLIENT_TOKEN)`, err: '' });
    expect(await cli('account', 'list')).toEqual({ code: 0, out: `${A}  free  manual  CLOUDFLARE_API_TOKEN  Main\n${B}  paid  manual  CLIENT_TOKEN  Client work`, err: '' });

    expect(await cli('account', 'set', A, '--plan', 'paid', '--token-env', 'MAIN_TOKEN')).toEqual({ code: 0, out: `changed account ${A}: ${A}  paid  manual  MAIN_TOKEN  Main`, err: '' });
    expect(await cli('account', 'set', A, '--label', 'Owner', '--token-env', 'CLOUDFLARE_API_TOKEN')).toEqual({ code: 0, out: `changed account ${A}: ${A}  paid  manual  CLOUDFLARE_API_TOKEN  Owner`, err: '' });

    expect(await cli('account', 'remove', B)).toEqual({ code: 0, out: `removed account ${B}`, err: '' });
    expect(await cli('account', 'list')).toEqual({ code: 0, out: `${A}  paid  manual  CLOUDFLARE_API_TOKEN  Owner`, err: '' });
  });

  it('add defaults to --plan auto, and set --plan auto goes back to detection, keeping the plan', async () => {
    await cli('init');
    expect(await cli('account', 'add', A, '--label', 'Main')).toEqual({ code: 0, out: `added account ${A} (free auto, reads CLOUDFLARE_API_TOKEN)`, err: '' });
    expect(await cli('account', 'add', B, '--label', 'Side', '--plan', 'auto')).toEqual({ code: 0, out: `added account ${B} (free auto, reads CLOUDFLARE_API_TOKEN)`, err: '' });
    expect((await cli('account', 'set', A, '--plan', 'paid')).out).toBe(`changed account ${A}: ${A}  paid  manual  CLOUDFLARE_API_TOKEN  Main`);
    expect((await cli('account', 'set', A, '--plan', 'auto')).out).toBe(`changed account ${A}: ${A}  paid  auto  CLOUDFLARE_API_TOKEN  Main`);
    expect((await cli('account', 'set', A, '--plan', 'free')).out).toBe(`changed account ${A}: ${A}  free  manual  CLOUDFLARE_API_TOKEN  Main`);
  });

  it('list prints the detected plan, the period end and the detection error', async () => {
    await cli('init');
    await cli('account', 'add', A, '--label', 'Main');
    await cli('account', 'add', B, '--label', 'Side', '--plan', 'free');
    const raw = new DatabaseSync(db);
    raw.prepare(`UPDATE core_accounts SET plan = 'paid', detected_plan = 'paid', period_start = '2026-11-23T00:00:00Z', period_end = '2026-12-23T00:00:00Z', plan_checked_at = '2026-12-05T10:00:00.000Z', plan_error = 'Cloudflare subscriptions answered HTTP 403' WHERE account_id = ?`).run(A);
    raw.prepare(`UPDATE core_accounts SET detected_plan = 'free' WHERE account_id = ?`).run(B);
    raw.close();
    expect((await cli('account', 'list')).out).toBe(
      `${A}  paid  auto  CLOUDFLARE_API_TOKEN  Main  detected paid  period end 2026-12-23  plan error: Cloudflare subscriptions answered HTTP 403\n` +
        `${B}  free  manual  CLOUDFLARE_API_TOKEN  Side  detected free`,
    );
  });

  it('refuses bad arguments with exit 2', async () => {
    await cli('init');
    await cli('account', 'add', A, '--label', 'Main', '--plan', 'free');
    expect(await cli('account', 'add', A, '--label', 'Again', '--plan', 'free')).toEqual({ code: 2, out: '', err: `account ${A} already exists; change it with flarealoy account set` });
    expect(await cli('account', 'add', 'not-an-id', '--label', 'x', '--plan', 'free')).toEqual({ code: 2, out: '', err: 'not a Cloudflare account ID: not-an-id; it has 32 lowercase hex characters' });
    expect(await cli('account', 'add', B, '--label', 'x', '--plan', 'pro')).toEqual({ code: 2, out: '', err: 'the plan is auto, free or paid, got: pro' });
    expect(await cli('account', 'set', A, '--plan', 'pro')).toEqual({ code: 2, out: '', err: 'the plan is auto, free or paid, got: pro' });
    expect(await cli('account', 'add', B, '--label', 'x', '--plan', 'free', '--token-env', 'bad-name')).toEqual({ code: 2, out: '', err: 'not an environment variable name: bad-name' });
    expect(await cli('account', 'add', B, '--label', ' ', '--plan', 'free')).toEqual({ code: 2, out: '', err: 'the label is empty' });
    expect(await cli('account', 'add', B, '--plan', 'free')).toEqual({ code: 2, out: '', err: 'account add needs --label' });
    expect(await cli('account', 'set', A)).toEqual({ code: 2, out: '', err: 'account set needs --label, --plan, --token-env or --limit' });
    expect(await cli('account', 'set', B, '--plan', 'paid')).toEqual({ code: 2, out: '', err: `no account ${B}; list them with flarealoy account list` });
    expect(await cli('account', 'remove', B)).toEqual({ code: 2, out: '', err: `no account ${B}; list them with flarealoy account list` });
    expect(await cli('account', 'list', '--plan', 'free')).toEqual({ code: 2, out: '', err: 'account list takes no options' });
    expect((await cli('account', 'nope')).err).toMatch(/^unknown account command: nope\nUsage: flarealoy account/);
    expect((await cli('account')).code).toBe(2);
    expect((await cli('account', '--help')).out).toMatch(/^Usage: flarealoy account <command>/);
  });

  it('needs the database: no file stops with run flarealoy init', async () => {
    expect(await cli('account', 'list')).toEqual({ code: 2, out: '', err: `no flarealoy database at ${db}; run flarealoy init` });
  });

  it('export carries core_accounts, and import loads them back byte-identical', async () => {
    await cli('init');
    await cli('account', 'add', A, '--label', 'Main', '--plan', 'free');
    await cli('account', 'add', B, '--label', 'Client work', '--plan', 'paid', '--token-env', 'CLIENT_TOKEN');
    const first = join(dir, 'first.json');
    expect((await cli('export', first)).code).toBe(0);
    const data = JSON.parse(readFileSync(first, 'utf8')) as { tables: Record<string, unknown[]> };
    expect(Object.keys(data.tables)[0]).toBe('core_accounts');
    expect(data.tables.core_accounts).toEqual([
      { id: 1, account_id: A, label: 'Main', plan: 'free', limits: null, token_env: null, ...NO_DETECTION, plan_source: 'manual' },
      { id: 2, account_id: B, label: 'Client work', plan: 'paid', limits: null, token_env: 'CLIENT_TOKEN', ...NO_DETECTION, plan_source: 'manual' },
    ]);

    db = join(dir, 'second.sqlite');
    expect(await cli('import', first)).toEqual({ code: 0, out: `imported 2 core_accounts, 0 core_zones, 0 revisions, 0 backups, 0 runs, 0 run_zones, 0 usage_samples into ${db}`, err: '' });
    expect((await cli('account', 'list')).out).toBe(`${A}  free  manual  CLOUDFLARE_API_TOKEN  Main\n${B}  paid  manual  CLIENT_TOKEN  Client work`);
    const second = join(dir, 'second.json');
    expect((await cli('export', second)).code).toBe(0);
    expect(readFileSync(second, 'utf8')).toBe(readFileSync(first, 'utf8'));
  });

  it('set --limit stores a limit override, list shows it, and =default removes it', async () => {
    await cli('init');
    await cli('account', 'add', A, '--label', 'Main', '--plan', 'free');
    const line = `${A}  free  manual  CLOUDFLARE_API_TOKEN  Main`;
    expect(await cli('account', 'set', A, '--limit', 'hyperdrive.queries=200000')).toEqual({ code: 0, out: `changed account ${A}: ${line}  limits hyperdrive.queries=200000`, err: '' });
    expect(await cli('account', 'list')).toEqual({ code: 0, out: `${line}  limits hyperdrive.queries=200000`, err: '' });
    // The specs apply in order, so the last one for a metric wins.
    expect((await cli('account', 'set', A, '--limit', 'hyperdrive.queries=5', '--limit', 'hyperdrive.queries=7')).out).toBe(`changed account ${A}: ${line}  limits hyperdrive.queries=7`);
    const file = join(dir, 'limits.json');
    expect((await cli('export', file)).code).toBe(0);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { tables: { core_accounts: { limits: string | null }[] } }).tables.core_accounts[0]?.limits).toBe('{"hyperdrive.queries":7}');
    // --limit leaves the other fields as they are, and the other fields leave the limits.
    expect((await cli('account', 'set', A, '--label', 'Owner')).out).toBe(`changed account ${A}: ${A}  free  manual  CLOUDFLARE_API_TOKEN  Owner  limits hyperdrive.queries=7`);
    expect(await cli('account', 'set', A, '--limit', 'hyperdrive.queries=default')).toEqual({ code: 0, out: `changed account ${A}: ${A}  free  manual  CLOUDFLARE_API_TOKEN  Owner`, err: '' });
    expect(await cli('account', 'list')).toEqual({ code: 0, out: `${A}  free  manual  CLOUDFLARE_API_TOKEN  Owner`, err: '' });
  });

  it('set --limit refuses an unknown metric or a bad value with exit 2, before the database opens', async () => {
    expect(await cli('account', 'set', A, '--limit', 'nope=1')).toEqual({ code: 2, out: '', err: 'unknown metric: nope; the metrics are hyperdrive.queries, workers.requests, kv.reads, kv.writes, kv.deletes, kv.lists, workers.cpu, d1.rows_read, d1.rows_written, d1.storage, do.requests, do.duration, do.rows_read, do.rows_written, do.storage, queues.operations' });
    expect(await cli('account', 'set', A, '--limit', 'hyperdrive.queries=0')).toEqual({ code: 2, out: '', err: 'the limit of hyperdrive.queries is a positive integer or default, got: 0' });
    expect(await cli('account', 'set', A, '--limit', 'hyperdrive.queries')).toEqual({ code: 2, out: '', err: '--limit takes <metric>=<n|default>, got: hyperdrive.queries' });
    await cli('init');
    await cli('account', 'add', A, '--label', 'Main', '--plan', 'free');
    expect(await cli('account', 'set', A, '--limit', 'nope=1')).toEqual({ code: 2, out: '', err: 'unknown metric: nope; the metrics are hyperdrive.queries, workers.requests, kv.reads, kv.writes, kv.deletes, kv.lists, workers.cpu, d1.rows_read, d1.rows_written, d1.storage, do.requests, do.duration, do.rows_read, do.rows_written, do.storage, queues.operations' });
    expect(await cli('account', 'list', '--limit', 'hyperdrive.queries=1')).toEqual({ code: 2, out: '', err: 'account list takes no options' });
    expect((await cli('account', 'add', B, '--label', 'x', '--plan', 'free', '--limit', 'hyperdrive.queries=1')).code).toBe(2);
    expect((await cli('account', 'list')).out).toBe(`${A}  free  manual  CLOUDFLARE_API_TOKEN  Main`);
  });

  it('the usage text names --limit', async () => {
    expect((await cli('account', '--help')).out).toMatch(/^ {2}--limit <metric>=<n\|default>$/m);
  });
});
