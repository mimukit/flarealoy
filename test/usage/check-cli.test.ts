// Phase 2 (#24): `flarealoy usage check` on a database file. A fake fetch answers the GraphQL
// request of each example account from a JSON fixture, so no test opens a connection.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, type UsageDeps } from '../../src/cli/run.js';

const A = '0123456789abcdef0123456789abcdef';
const B = 'fedcba9876543210fedcba9876543210';
const NOW = new Date('2026-12-01T10:57:31Z');
const TOKEN = 'test-token-value';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

let dir: string;
let db: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flarealoy-usage-cli-'));
  db = join(dir, 'flarealoy.sqlite');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake fetch that answers each account with its fixture and records the account IDs it read. */
function byAccount(fixtures: Record<string, string>) {
  const accounts: string[] = [];
  const fetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const account = (JSON.parse(String(init?.body)) as { variables: { account: string } }).variables.account;
    accounts.push(account);
    const name = fixtures[account];
    if (name === undefined) throw new Error(`no fixture for ${account}`);
    return new Response(fixture(name), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { accounts, fetch: fetch as typeof globalThis.fetch };
}

async function cli(argv: string[], deps: UsageDeps = {}, env: Record<string, string> = { CLOUDFLARE_API_TOKEN: TOKEN }) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { FLAREALOY_DB: db, ...env }, { out: (l) => out.push(l), err: (l) => err.push(l) }, { now: () => NOW, ...deps });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function setup(...accounts: string[][]) {
  expect((await cli(['init'])).code).toBe(0);
  for (const args of accounts) expect((await cli(['account', 'add', ...args])).code).toBe(0);
}

const HEADER = 'ACCOUNT       METRIC              USED    LIMIT    PERCENT  PROJECTED  RESETS IN';
// normal.json has Hyperdrive queries only; empty-day.json has no usage. Each free account prints six rows.
const MAIN = [
  'Main          Hyperdrive queries  91,204  100,000  91%      95,134     13h 6m',
  'Main          Workers requests    0       100,000  0%       0          13h 6m',
  'Main          KV reads            0       100,000  0%       0          13h 6m',
  'Main          KV writes           0       1,000    0%       0          13h 6m',
  'Main          KV deletes          0       1,000    0%       0          13h 6m',
  'Main          KV lists            0       1,000    0%       0          13h 6m',
];
const SIDE = [
  'Side project  Hyperdrive queries  0       100,000  0%       0          13h 2m',
  'Side project  Workers requests    0       100,000  0%       0          13h 2m',
  'Side project  KV reads            0       100,000  0%       0          13h 2m',
  'Side project  KV writes           0       1,000    0%       0          13h 2m',
  'Side project  KV deletes          0       1,000    0%       0          13h 2m',
  'Side project  KV lists            0       1,000    0%       0          13h 2m',
];
// The widths follow the printed rows, so a table of one account has its own widths.
const SIDE_ONLY = [
  'ACCOUNT       METRIC              USED  LIMIT    PERCENT  PROJECTED  RESETS IN',
  'Side project  Hyperdrive queries  0     100,000  0%       0          13h 2m',
  'Side project  Workers requests    0     100,000  0%       0          13h 2m',
  'Side project  KV reads            0     100,000  0%       0          13h 2m',
  'Side project  KV writes           0     1,000    0%       0          13h 2m',
  'Side project  KV deletes          0     1,000    0%       0          13h 2m',
  'Side project  KV lists            0     1,000    0%       0          13h 2m',
];
const MAIN_ONLY = [
  'ACCOUNT  METRIC              USED    LIMIT    PERCENT  PROJECTED  RESETS IN',
  'Main     Hyperdrive queries  91,204  100,000  91%      95,134     13h 6m',
  'Main     Workers requests    0       100,000  0%       0          13h 6m',
  'Main     KV reads            0       100,000  0%       0          13h 6m',
  'Main     KV writes           0       1,000    0%       0          13h 6m',
  'Main     KV deletes          0       1,000    0%       0          13h 6m',
  'Main     KV lists            0       1,000    0%       0          13h 6m',
];

describe('flarealoy usage check', () => {
  it('prints one table for two accounts and exits 0', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'free']);
    const fake = byAccount({ [A]: 'normal.json', [B]: 'empty-day.json' });
    expect(await cli(['usage', 'check'], { usageFetch: fake.fetch })).toEqual({ code: 0, out: [HEADER, ...MAIN, ...SIDE].join('\n'), err: '' });
    expect(fake.accounts).toEqual([A, B]);
  });

  it('reads one account when the command names it', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'free']);
    const fake = byAccount({ [A]: 'normal.json', [B]: 'empty-day.json' });
    expect(await cli(['usage', 'check', B], { usageFetch: fake.fetch })).toEqual({ code: 0, out: SIDE_ONLY.join('\n'), err: '' });
    expect(fake.accounts).toEqual([B]);
  });

  it('gives a paid account without overrides one row and no read', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'paid']);
    const fake = byAccount({ [A]: 'normal.json' });
    expect(await cli(['usage', 'check'], { usageFetch: fake.fetch })).toEqual({ code: 0, out: [HEADER, ...MAIN, 'Side project  paid plan, no limits'].join('\n'), err: '' });
    expect(fake.accounts).toEqual([A]);
  });

  it('reads a paid account with a limit override against that limit', async () => {
    await setup([B, '--label', 'Side project', '--plan', 'paid']);
    expect((await cli(['account', 'set', B, '--limit', 'hyperdrive.queries=200000'])).code).toBe(0);
    const fake = byAccount({ [B]: 'normal.json' });
    expect(await cli(['usage', 'check'], { usageFetch: fake.fetch })).toEqual({
      code: 0,
      out: [
        'ACCOUNT       METRIC              USED    LIMIT    PERCENT  PROJECTED  RESETS IN',
        'Side project  Hyperdrive queries  91,204  200,000  45%      95,134     13h 6m',
      ].join('\n'),
      err: '',
    });
  });

  it('prints a GraphQL error on stderr, still prints the other account, and exits 1', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'free']);
    const fake = byAccount({ [A]: 'graphql-error.json', [B]: 'empty-day.json' });
    expect(await cli(['usage', 'check'], { usageFetch: fake.fetch })).toEqual({
      code: 1,
      out: SIDE_ONLY.join('\n'),
      err: `Main (${A}): GraphQL: not authorized for that account`,
    });
    expect(fake.accounts).toEqual([A, B]);
  });

  it('prints a missing token on stderr and exits 1 after the other accounts', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'free', '--token-env', 'SIDE_TOKEN']);
    const fake = byAccount({ [A]: 'normal.json' });
    expect(await cli(['usage', 'check'], { usageFetch: fake.fetch })).toEqual({
      code: 1,
      out: MAIN_ONLY.join('\n'),
      err: `Side project (${B}): SIDE_TOKEN is not set; this account reads its Cloudflare token from SIDE_TOKEN`,
    });
    const none = await cli(['usage', 'check', A], { usageFetch: fake.fetch }, {});
    expect(none.code).toBe(1);
    expect(none.out).toBe('');
    expect(none.err).toBe(`Main (${A}): CLOUDFLARE_API_TOKEN is not set; flarealoy reads the Cloudflare token from CLOUDFLARE_API_TOKEN or CLOUDFLARE_WRITE_TOKEN only`);
  });

  it('exits 2 on an unknown or bad account ID, and on extra arguments', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free']);
    const fake = byAccount({});
    expect(await cli(['usage', 'check', B], { usageFetch: fake.fetch })).toEqual({ code: 2, out: '', err: `no account ${B}; list them with flarealoy account list` });
    expect(await cli(['usage', 'check', 'nope'], { usageFetch: fake.fetch })).toEqual({ code: 2, out: '', err: 'not a Cloudflare account ID: nope; it has 32 lowercase hex characters' });
    expect(await cli(['usage', 'check', A, B], { usageFetch: fake.fetch })).toEqual({ code: 2, out: '', err: 'usage check takes at most one account ID' });
    expect(fake.accounts).toEqual([]);
  });

  it('says so when the database has no accounts, and exits 0', async () => {
    await setup();
    expect(await cli(['usage', 'check'])).toEqual({ code: 0, out: 'no accounts; add one with flarealoy account add', err: '' });
  });

  it('needs the database: no file stops with run flarealoy init', async () => {
    expect(await cli(['usage', 'check'])).toEqual({ code: 2, out: '', err: `no flarealoy database at ${db}; run flarealoy init` });
  });
});

describe('flarealoy usage help', () => {
  it('prints the usage commands with --help, and exits 2 without a command or on an unknown one', async () => {
    const help = await cli(['usage', '--help']);
    expect(help.code).toBe(0);
    expect(help.out).toMatch(/^Usage: flarealoy usage <command>/);
    expect(help.out).toMatch(/^ {2}check \[<account-id>\] {2,}/m);
    const bare = await cli(['usage']);
    expect(bare.code).toBe(2);
    expect(bare.err).toMatch(/^Usage: flarealoy usage <command>/);
    const unknown = await cli(['usage', 'nope']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toMatch(/^unknown usage command: nope\nUsage: flarealoy usage/);
  });

  it('is in the top-level usage', async () => {
    const help = (await cli(['--help'])).out;
    expect(help).toMatch(/^ {2}usage <command> {2,}Alert before an account reaches a Cloudflare plan limit$/m);
    expect(help).toContain('Run flarealoy usage --help for the usage commands.');
  });
});
