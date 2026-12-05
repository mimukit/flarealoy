// flarealoy usage check|--help: reads the usage of every account, or of one, and prints one table
// with each metric against its limit: today (UTC) for a free account, the billing period for a
// paid one, with the estimated overage cost. The plan and the period are the stored ones (the
// usage.check job detects them). A storage gauge (D1, Durable Objects) prints its newest size with
// no projection and no reset. A failed read prints the account and the error on stderr, and the
// other accounts still print; when only some product requests fail, the account prints its other
// metrics and the failed products on stderr. The usage.check job does the same reads on a schedule.
import { AccountError, checkAccountId, type Account } from '../../../core/accounts.js';
import { StoreError } from '../../../core/store.js';
import { requireRead } from '../../../core/tokens.js';
import type { Io } from '../../security/cli/run.js';
import { evaluate, formatAmount, formatCost, formatDuration, formatTimeLeft, type Evaluation } from '../core/evaluate.js';
import { limitsFor } from '../core/limits.js';
import type { Fetch } from '../node/api.js';

export interface UsageDeps {
  /** The fetch of the GraphQL reads. Default: the global fetch. Tests pass a fake. */
  usageFetch?: Fetch;
  /** The clock. */
  now?: () => Date;
}

export const USAGE_USAGE = `Usage: flarealoy usage <command> [options]

Commands:
  check [<account-id>]  Read the usage of every account, or of one, and print each metric: used,
                        limit, percent, projected total at the reset, and the time to the reset.
                        A free account counts today (UTC) against the Free daily limits. A paid
                        account counts its billing period against the included amounts, with the
                        estimated overage cost now and at the period end. It reads Workers,
                        KV, Hyperdrive, D1, Durable Objects and Queues, one request for each.
                        D1 and Durable Objects storage show the newest size against 5 GB, with
                        no projection; on a paid account, COST is the estimated cost of one
                        month at that size.

Options:
  -h, --help            Show this help

Exit codes: 0 every read worked, 1 a read failed, 2 a usage error or a missing database.

Environment:
  FLAREALOY_DB          The database file
  CLOUDFLARE_API_TOKEN  The read token (CLOUDFLARE_WRITE_TOKEN when only that one is set), or the
                        variable an account names with flarealoy account set --token-env`;

const HEADER = ['ACCOUNT', 'METRIC', 'USED', 'LIMIT', 'PERCENT', 'PROJECTED', 'RESETS IN'];
/** The columns a paid account adds: the estimated overage cost now and at the period end. */
const COST_HEADER = ['COST', 'PROJ. COST'];

const number = (n: number) => n.toLocaleString('en-US');

/** The table text: every cell padded to the widest cell of its column, two spaces apart. */
function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0))) ?? [];
  return rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
}

/**
 * One table row. A free row has the 7 HEADER cells; a paid row adds the 2 cost cells. A gauge has
 * no projection and no reset, and its cost is the estimated cost of one month at its size.
 */
function row(label: string, e: Evaluation): string[] {
  const amount = (n: number) => formatAmount(e.metric, n);
  const gauge = e.metric.kind === 'gauge';
  const limit = e.limit === null ? 'no limit' : amount(e.limit);
  const percent = e.percent === null ? '-' : `${e.percent}%`;
  const projected = gauge ? '-' : amount(e.projected);
  if (e.kind === 'day') return [label, e.metric.label, amount(e.used), limit, percent, projected, gauge ? '-' : formatDuration(e.minutesToReset)];
  const cost = (usd: number | null) => (usd === null ? '-' : formatCost(usd));
  return [
    label,
    e.metric.label,
    `${amount(e.used)}${e.partial && !gauge ? ' (partial)' : ''}`,
    limit,
    percent,
    projected,
    gauge ? '-' : `${formatTimeLeft(e.minutesToReset)} (${e.periodEnd.slice(0, 10)})`,
    cost(e.cost),
    gauge ? '-' : cost(e.projectedCost),
  ];
}

/** Runs `flarealoy usage <command>` and returns the exit code. */
export async function runUsage(argv: string[], env: Record<string, string | undefined>, io: Io, deps: UsageDeps = {}): Promise<number> {
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h' || (command !== undefined && rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h'))) {
    io.out(USAGE_USAGE);
    return 0;
  }
  switch (command) {
    case 'check':
      return runCheck(rest, env, io, deps);
    case undefined:
      io.err(USAGE_USAGE);
      return 2;
    default:
      io.err(`unknown usage command: ${command}`);
      io.err(USAGE_USAGE);
      return 2;
  }
}

/** `flarealoy usage check [<account-id>]`: 0 every read worked, 1 a read failed, 2 a usage error. */
async function runCheck(args: string[], env: Record<string, string | undefined>, io: Io, deps: UsageDeps): Promise<number> {
  let accounts: Account[];
  try {
    if (args.length > 1) {
      io.err('usage check takes at most one account ID');
      return 2;
    }
    if (args[0]?.startsWith('-')) {
      io.err(`unknown option: ${args[0]}`);
      io.err(USAGE_USAGE);
      return 2;
    }
    const only = args[0] === undefined ? undefined : checkAccountId(args[0]);
    // A dynamic import, so node:sqlite loads only after main.ts filters its warning.
    const { openDatabase, resolveDbPath } = await import('../../../node/sqlite-store.js');
    const { accountStore } = await import('../../../node/accounts-store.js');
    const db = openDatabase(resolveDbPath(env));
    try {
      const store = accountStore(db);
      if (only === undefined) {
        accounts = store.list();
      } else {
        const account = store.get(only);
        if (account === undefined) throw new AccountError(`no account ${only}; list them with flarealoy account list`);
        accounts = [account];
      }
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof AccountError || error instanceof StoreError) {
      io.err(error.message);
      return 2;
    }
    io.err(`error: ${(error as Error).message ?? String(error)}`);
    return 2;
  }
  if (accounts.length === 0) {
    io.out('no accounts; add one with flarealoy account add');
    return 0;
  }

  const { fetchUsageApi } = await import('../node/api.js');
  const api = fetchUsageApi(deps.usageFetch);
  const now = (deps.now ?? (() => new Date()))();
  const day = now.toISOString().slice(0, 10);
  const rows: string[][] = [];
  let failed = false;
  for (const account of accounts) {
    const limits = limitsFor(account, now);
    const period = limits.find((l) => l.kind === 'period')?.readFrom;
    try {
      const token = requireRead(env, account);
      const reading = await api.read({ accountId: account.accountId, token: token.value, metrics: limits.map((l) => l.metric), day, until: now, ...(period === undefined ? {} : { period }) });
      for (const limit of limits) {
        const metric = reading.metrics.find((m) => m.metric === limit.metric.id);
        if (metric !== undefined) rows.push(row(account.label, evaluate(metric, limit, reading.dataUntil)));
      }
      if (reading.errors !== undefined) {
        failed = true;
        io.err(`${account.label} (${account.accountId}): ${reading.errors.join('; ')}`);
      }
    } catch (error) {
      failed = true;
      io.err(`${account.label} (${account.accountId}): ${(error as Error).message ?? String(error)}`);
    }
  }
  // The cost columns show only when a paid account prints.
  const header = rows.some((r) => r.length > HEADER.length) ? [...HEADER, ...COST_HEADER] : HEADER;
  if (rows.length > 0) for (const line of table([header, ...rows])) io.out(line);
  return failed ? 1 : 0;
}
