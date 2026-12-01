// flarealoy usage check|--help: reads today's usage (UTC) of every account, or of one, and prints
// one table with each metric against its limit. A failed read prints the account and the error on
// stderr, and the other accounts still print. The usage.check job does the same reads on a schedule.
import { AccountError, checkAccountId, type Account } from '../../../core/accounts.js';
import { StoreError } from '../../../core/store.js';
import { requireRead } from '../../../core/tokens.js';
import type { Io } from '../../security/cli/run.js';
import { evaluate, formatDuration } from '../core/evaluate.js';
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
  check [<account-id>]  Read today's usage (UTC) of every account, or of one, and print each
                        metric: used, limit, percent, projected total at 00:00 UTC, and the
                        time to the reset. A paid account without limit overrides has no limits.

Options:
  -h, --help            Show this help

Exit codes: 0 every read worked, 1 a read failed, 2 a usage error or a missing database.

Environment:
  FLAREALOY_DB          The database file
  CLOUDFLARE_API_TOKEN  The read token (CLOUDFLARE_WRITE_TOKEN when only that one is set), or the
                        variable an account names with flarealoy account set --token-env`;

const HEADER = ['ACCOUNT', 'METRIC', 'USED', 'LIMIT', 'PERCENT', 'PROJECTED', 'RESETS IN'];
const NO_LIMITS = 'paid plan, no limits';

const number = (n: number) => n.toLocaleString('en-US');

/**
 * The table text: every cell padded to the widest cell of its column, two spaces apart. A short
 * row (an account without limits) takes no part in the widths of the columns after its first.
 */
function table(rows: readonly (readonly string[])[]): string[] {
  const widths = HEADER.map((_, i) => Math.max(...rows.filter((row) => i === 0 || row.length === HEADER.length).map((row) => row[i]?.length ?? 0)));
  return rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ').trimEnd());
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
  const rows: string[][] = [HEADER];
  let failed = false;
  for (const account of accounts) {
    const limits = limitsFor(account);
    if (limits.length === 0) {
      rows.push([account.label, NO_LIMITS]);
      continue;
    }
    try {
      const token = requireRead(env, account);
      const reading = await api.read({ accountId: account.accountId, token: token.value, metrics: limits.map((l) => l.metric), day, until: now });
      for (const limit of limits) {
        const metric = reading.metrics.find((m) => m.metric === limit.metric.id);
        if (metric === undefined) continue;
        const e = evaluate(metric, limit, reading.dataUntil);
        rows.push([account.label, e.metric.label, number(e.used), number(e.limit), `${e.percent}%`, number(e.projected), formatDuration(e.minutesToReset)]);
      }
    } catch (error) {
      failed = true;
      io.err(`${account.label} (${account.accountId}): ${(error as Error).message ?? String(error)}`);
    }
  }
  if (rows.length > 1) for (const line of table(rows)) io.out(line);
  return failed ? 1 : 0;
}
