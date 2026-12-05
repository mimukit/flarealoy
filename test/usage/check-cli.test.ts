// Phase 2 (#24): `flarealoy usage check` on a database file. A fake fetch answers the GraphQL
// request of each example account from a JSON fixture, so no test opens a connection. Plan 0008
// phase 4: the D1, Durable Objects and Queues rows, and one request for each product.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, type UsageDeps } from '../../src/cli/run.js';
import { accountStore } from '../../src/node/accounts-store.js';
import { openDatabase } from '../../src/node/sqlite-store.js';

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

/** The datasets of D1, Durable Objects and Queues, by product. */
const NEW_PRODUCTS = { d1: /d1(Analytics|Storage)AdaptiveGroups/, do: /durableObjects/, queues: /queueMessageOperations/ };
type NewProduct = keyof typeof NEW_PRODUCTS;

/**
 * A fake fetch that answers the Hyperdrive, Workers and KV requests of each account with its
 * fixture, and the D1, Durable Objects and Queues requests with `others` (a fixture, or an HTTP
 * error status), else no usage. A GraphQL error fixture answers every request of its account. It
 * records the account ID of each request, once for each account in a row.
 */
function byAccount(fixtures: Record<string, string>, others: Partial<Record<NewProduct, string | number>> = {}) {
  const accounts: string[] = [];
  const fetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: { account: string } };
    const account = variables.account;
    if (accounts.at(-1) !== account) accounts.push(account);
    const name = fixtures[account];
    if (name === undefined) throw new Error(`no fixture for ${account}`);
    const product = (Object.keys(NEW_PRODUCTS) as NewProduct[]).find((p) => NEW_PRODUCTS[p].test(query));
    const answer = product === undefined || name === 'graphql-error.json' ? name : (others[product] ?? 'empty-all.json');
    if (typeof answer === 'number') return new Response(JSON.stringify({ errors: [{ message: 'internal error' }] }), { status: answer, headers: { 'Content-Type': 'application/json' } });
    return new Response(fixture(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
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

const HEADER = 'ACCOUNT       METRIC                        USED     LIMIT        PERCENT  PROJECTED  RESETS IN';
// normal.json has Hyperdrive queries only; empty-day.json has no usage, and the D1, Durable Objects
// and Queues requests answer no usage. Each free account prints fifteen rows; a storage gauge has
// no projection and no reset.
const MAIN = [
  'Main          Hyperdrive queries            91,204   100,000      91%      95,134     13h 6m',
  'Main          Workers requests              0        100,000      0%       0          13h 6m',
  'Main          KV reads                      0        100,000      0%       0          13h 6m',
  'Main          KV writes                     0        1,000        0%       0          13h 6m',
  'Main          KV deletes                    0        1,000        0%       0          13h 6m',
  'Main          KV lists                      0        1,000        0%       0          13h 6m',
  'Main          D1 rows read                  0        5,000,000    0%       0          13h 6m',
  'Main          D1 rows written               0        100,000      0%       0          13h 6m',
  'Main          D1 storage                    0 bytes  5.00 GB      0%       -          -',
  'Main          Durable Objects requests      0        100,000      0%       0          13h 6m',
  'Main          Durable Objects duration      0 GB-s   13,000 GB-s  0%       0 GB-s     13h 6m',
  'Main          Durable Objects rows read     0        5,000,000    0%       0          13h 6m',
  'Main          Durable Objects rows written  0        100,000      0%       0          13h 6m',
  'Main          Durable Objects storage       0 bytes  5.00 GB      0%       -          -',
  'Main          Queues operations             0        10,000       0%       0          13h 6m',
];
const SIDE = [
  'Side project  Hyperdrive queries            0        100,000      0%       0          13h 2m',
  'Side project  Workers requests              0        100,000      0%       0          13h 2m',
  'Side project  KV reads                      0        100,000      0%       0          13h 2m',
  'Side project  KV writes                     0        1,000        0%       0          13h 2m',
  'Side project  KV deletes                    0        1,000        0%       0          13h 2m',
  'Side project  KV lists                      0        1,000        0%       0          13h 2m',
  'Side project  D1 rows read                  0        5,000,000    0%       0          13h 2m',
  'Side project  D1 rows written               0        100,000      0%       0          13h 2m',
  'Side project  D1 storage                    0 bytes  5.00 GB      0%       -          -',
  'Side project  Durable Objects requests      0        100,000      0%       0          13h 2m',
  'Side project  Durable Objects duration      0 GB-s   13,000 GB-s  0%       0 GB-s     13h 2m',
  'Side project  Durable Objects rows read     0        5,000,000    0%       0          13h 2m',
  'Side project  Durable Objects rows written  0        100,000      0%       0          13h 2m',
  'Side project  Durable Objects storage       0 bytes  5.00 GB      0%       -          -',
  'Side project  Queues operations             0        10,000       0%       0          13h 2m',
];
// The widths follow the printed rows, so a table of one account has its own widths.
const SIDE_ONLY = [
  'ACCOUNT       METRIC                        USED     LIMIT        PERCENT  PROJECTED  RESETS IN',
  'Side project  Hyperdrive queries            0        100,000      0%       0          13h 2m',
  'Side project  Workers requests              0        100,000      0%       0          13h 2m',
  'Side project  KV reads                      0        100,000      0%       0          13h 2m',
  'Side project  KV writes                     0        1,000        0%       0          13h 2m',
  'Side project  KV deletes                    0        1,000        0%       0          13h 2m',
  'Side project  KV lists                      0        1,000        0%       0          13h 2m',
  'Side project  D1 rows read                  0        5,000,000    0%       0          13h 2m',
  'Side project  D1 rows written               0        100,000      0%       0          13h 2m',
  'Side project  D1 storage                    0 bytes  5.00 GB      0%       -          -',
  'Side project  Durable Objects requests      0        100,000      0%       0          13h 2m',
  'Side project  Durable Objects duration      0 GB-s   13,000 GB-s  0%       0 GB-s     13h 2m',
  'Side project  Durable Objects rows read     0        5,000,000    0%       0          13h 2m',
  'Side project  Durable Objects rows written  0        100,000      0%       0          13h 2m',
  'Side project  Durable Objects storage       0 bytes  5.00 GB      0%       -          -',
  'Side project  Queues operations             0        10,000       0%       0          13h 2m',
];
const MAIN_ONLY = [
  'ACCOUNT  METRIC                        USED     LIMIT        PERCENT  PROJECTED  RESETS IN',
  'Main     Hyperdrive queries            91,204   100,000      91%      95,134     13h 6m',
  'Main     Workers requests              0        100,000      0%       0          13h 6m',
  'Main     KV reads                      0        100,000      0%       0          13h 6m',
  'Main     KV writes                     0        1,000        0%       0          13h 6m',
  'Main     KV deletes                    0        1,000        0%       0          13h 6m',
  'Main     KV lists                      0        1,000        0%       0          13h 6m',
  'Main     D1 rows read                  0        5,000,000    0%       0          13h 6m',
  'Main     D1 rows written               0        100,000      0%       0          13h 6m',
  'Main     D1 storage                    0 bytes  5.00 GB      0%       -          -',
  'Main     Durable Objects requests      0        100,000      0%       0          13h 6m',
  'Main     Durable Objects duration      0 GB-s   13,000 GB-s  0%       0 GB-s     13h 6m',
  'Main     Durable Objects rows read     0        5,000,000    0%       0          13h 6m',
  'Main     Durable Objects rows written  0        100,000      0%       0          13h 6m',
  'Main     Durable Objects storage       0 bytes  5.00 GB      0%       -          -',
  'Main     Queues operations             0        10,000       0%       0          13h 6m',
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

  // Plan 0008 phase 3: a paid account prints its billing period totals against the included amounts.
  const PAID_NOW = new Date('2026-12-05T10:57:31Z');
  const PERIOD = { periodStart: '2026-11-23T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' };
  /** Stores a detected Workers Paid period on an account, as the usage.check job does. */
  function detectPaid(accountId: string, period: { periodStart: string; periodEnd: string } = PERIOD) {
    const handle = openDatabase(db);
    try {
      accountStore(handle).planDetected(accountId, { plan: 'paid', ...period }, PAID_NOW.toISOString());
    } finally {
      handle.close();
    }
  }
  /** The cells of each output line: columns are two or more spaces apart. */
  const cells = (out: string) => out.split('\n').map((line) => line.split(/ {2,}/));
  /** A fake fetch that answers every read with one fixture and records the request bodies. */
  function recording(name: string) {
    const bodies: { query: string; variables: Record<string, string> }[] = [];
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> };
      bodies.push(body);
      // The D1, Durable Objects and Queues requests answer no usage.
      const answer = Object.values(NEW_PRODUCTS).some((dataset) => dataset.test(body.query)) ? 'empty-all.json' : name;
      return new Response(fixture(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof globalThis.fetch;
    return { bodies, fetch };
  }

  it('prints a paid account with its period totals, the included amounts, the cost and the period end', async () => {
    await setup([B, '--label', 'Side project', '--plan', 'paid']);
    detectPaid(B);
    const fake = recording('paid-period.json');
    const result = await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(fake.bodies[0]?.variables.period).toBe('2026-11-23T00:00:00Z');
    // 2026-12-05T10:55 (the newest minute) to 2026-12-23T00:00 is 25,265 minutes: 17d 13h.
    const reset = '17d 13h (2026-12-23)';
    // The header and the Hyperdrive, Workers and KV rows; the D1, Durable Objects and Queues rows have their own test.
    expect(cells(result.out).slice(0, 8)).toEqual([
      ['ACCOUNT', 'METRIC', 'USED', 'LIMIT', 'PERCENT', 'PROJECTED', 'RESETS IN', 'COST', 'PROJ. COST'],
      ['Side project', 'Hyperdrive queries', '2,500,000', 'no limit', '-', '2,550,530', reset, '-', '-'],
      ['Side project', 'Workers requests', '7,000,000', '10,000,000', '70%', '7,210,542', reset, '$0.00', '$0.00'],
      ['Side project', 'KV reads', '900,000', '10,000,000', '9%', '900,000', reset, '$0.00', '$0.00'],
      ['Side project', 'KV writes', '0', '1,000,000', '0%', '0', reset, '$0.00', '$0.00'],
      ['Side project', 'KV deletes', '0', '1,000,000', '0%', '0', reset, '$0.00', '$0.00'],
      ['Side project', 'KV lists', '0', '1,000,000', '0%', '0', reset, '$0.00', '$0.00'],
      ['Side project', 'Workers CPU time', '872,248 ms', '30,000,000 ms', '2%', '914,356 ms', reset, '$0.00', '$0.00'],
    ]);
  });

  it('prints free and paid accounts in one table, the free rows without the cost', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free'], [B, '--label', 'Side project', '--plan', 'paid']);
    detectPaid(B);
    const fake = byAccount({ [A]: 'empty-day.json', [B]: 'paid-period.json' });
    const lines = cells((await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW })).out);
    expect(lines[1]).toEqual(['Main', 'Hyperdrive queries', '0', '100,000', '0%', '0', '13h 2m']);
    expect(lines[16]?.slice(0, 4)).toEqual(['Side project', 'Hyperdrive queries', '2,500,000', 'no limit']);
  });

  it('measures a paid override against the period total', async () => {
    await setup([B, '--label', 'Side project', '--plan', 'paid']);
    detectPaid(B);
    expect((await cli(['account', 'set', B, '--limit', 'workers.requests=8000000'])).code).toBe(0);
    const fake = byAccount({ [B]: 'paid-period.json' });
    const lines = cells((await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW })).out);
    expect(lines[2]?.slice(0, 5)).toEqual(['Side project', 'Workers requests', '7,000,000', '8,000,000', '87%']);
  });

  it('marks a partial period total and reads from the period end - 32 days', async () => {
    await setup([B, '--label', 'Side project', '--plan', 'paid']);
    detectPaid(B, { periodStart: '2026-11-01T00:00:00Z', periodEnd: '2026-12-23T00:00:00Z' });
    const fake = recording('paid-period.json');
    const lines = cells((await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW })).out);
    expect(fake.bodies[0]?.variables.period).toBe('2026-11-21T00:00:00Z');
    expect(lines[2]?.slice(0, 3)).toEqual(['Side project', 'Workers requests', '7,000,000 (partial)']);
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

  // Plan 0008 phase 4: the D1, Durable Objects and Queues rows.
  const RECORDED = { d1: 'd1.json', do: 'durable-objects.json', queues: 'queues.json' } as const;
  /** The rows of one account and the metrics of D1, Durable Objects and Queues. */
  const newRows = (out: string, label: string) => cells(out).filter((row) => row[0] === label && /^(D1|Durable Objects|Queues) /.test(row[1] ?? ''));

  it('prints the D1, Durable Objects and Queues metrics of a free account with the Free limits', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free']);
    const fake = byAccount({ [A]: 'empty-day.json' }, RECORDED);
    const result = await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW });
    expect(result).toMatchObject({ code: 0, err: '' });
    // 785 minutes from 10:55 (the newest minute, from Queues) to 00:00 UTC.
    const reset = '13h 5m';
    expect(newRows(result.out, 'Main')).toEqual([
      // D1 projects from the last full hour: 240,000 and 6,000 rows in the 09:00 hour.
      ['Main', 'D1 rows read', '1,200,000', '5,000,000', '24%', '4,340,000', reset],
      ['Main', 'D1 rows written', '30,000', '100,000', '30%', '108,500', reset],
      // A gauge: the newest size, with no projection and no reset.
      ['Main', 'D1 storage', '3.50 GB', '5.00 GB', '70%', '-', '-'],
      ['Main', 'Durable Objects requests', '80,000', '100,000', '80%', '86,542', reset],
      ['Main', 'Durable Objects duration', '1,235 GB-s', '13,000 GB-s', '9%', '1,444 GB-s', reset],
      ['Main', 'Durable Objects rows read', '4,000,000', '5,000,000', '80%', '4,000,000', reset],
      ['Main', 'Durable Objects rows written', '95,000', '100,000', '95%', '95,654', reset],
      ['Main', 'Durable Objects storage', '4.50 GB', '5.00 GB', '90%', '-', '-'],
      ['Main', 'Queues operations', '7,100', '10,000', '71%', '7,885', reset],
    ]);
  });

  it('prints the D1, Durable Objects and Queues metrics of a paid account with the included amounts and the cost', async () => {
    await setup([B, '--label', 'Side project', '--plan', 'paid']);
    detectPaid(B);
    const fake = byAccount({ [B]: 'paid-period.json' }, RECORDED);
    const result = await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW });
    expect(result).toMatchObject({ code: 0, err: '' });
    const reset = '17d 13h (2026-12-23)';
    const rows = newRows(result.out, 'Side project');
    expect(rows.map((row) => row.slice(1, 5))).toEqual([
      ['D1 rows read', '900,000,000', '25,000,000,000', '3%'],
      ['D1 rows written', '4,000,000', '50,000,000', '8%'],
      ['D1 storage', '3.50 GB', '5.00 GB', '70%'],
      ['Durable Objects requests', '950,000', '1,000,000', '95%'],
      ['Durable Objects duration', '401,234 GB-s', '400,000 GB-s', '100%'],
      ['Durable Objects rows read', '30,000,000', '25,000,000,000', '0%'],
      ['Durable Objects rows written', '2,000,000', '50,000,000', '4%'],
      ['Durable Objects storage', '4.50 GB', '5.00 GB', '90%'],
      ['Queues operations', '9,263', '1,000,000', '0%'],
    ]);
    // 1,234 GB-s above 400,000 at $12.50 per million GB-s; 16 GB-s an hour to the period end.
    expect(rows[4]).toEqual(['Side project', 'Durable Objects duration', '401,234 GB-s', '400,000 GB-s', '100%', '407,971 GB-s', reset, '$0.02', '$0.10']);
    // A gauge has the cost of one month at its size, and no projection.
    expect(rows[2]).toEqual(['Side project', 'D1 storage', '3.50 GB', '5.00 GB', '70%', '-', '-', '$0.00', '-']);
  });

  it('prints a failed product request on stderr, still prints the other metrics, and exits 1', async () => {
    await setup([A, '--label', 'Main', '--plan', 'free']);
    const fake = byAccount({ [A]: 'normal.json' }, { d1: 500, queues: 'queues.json' });
    const result = await cli(['usage', 'check'], { usageFetch: fake.fetch, now: () => PAID_NOW });
    expect(result.code).toBe(1);
    expect(result.err).toBe(`Main (${A}): D1: Cloudflare GraphQL answered HTTP 500: internal error`);
    const metrics = cells(result.out).slice(1).map((row) => row[1]);
    expect(metrics).toContain('Hyperdrive queries');
    expect(metrics).toContain('Queues operations');
    expect(metrics.filter((m) => m?.startsWith('D1 '))).toEqual([]);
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
