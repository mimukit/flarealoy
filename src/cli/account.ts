// flarealoy account add|list|set|remove: edits the core accounts table. The usage module reads it.
import { parseArgs } from 'node:util';
import {
  AccountError,
  checkAccountId,
  checkLabel,
  checkPlanChoice,
  planChoiceChange,
  checkTokenEnv,
  tokenVariable,
  type Account,
  type AccountChange,
  type AccountStore,
} from '../core/accounts.js';
import { StoreError } from '../core/store.js';
import type { Io } from '../modules/security/cli/run.js';
import { applyLimitSpecs, METRICS, parseOverrides } from '../modules/usage/core/limits.js';

export const ACCOUNT_USAGE = `Usage: flarealoy account <command> [options]

Commands:
  add <account-id> --label <text> [--plan auto|free|paid] [--token-env <NAME>]
                    Add a Cloudflare account
  list              Print one line per account: ID, plan, plan source, token variable,
                    label, then the detected plan, the period end, the limit overrides and
                    the detection error when the account has them
  set <account-id> [--label <text>] [--plan auto|free|paid] [--token-env <NAME>]
                   [--limit <metric>=<n|default>]...
                    Change an account; --token-env CLOUDFLARE_API_TOKEN goes back to the default
  remove <account-id>
                    Remove an account

Options:
  --label <text>        The account label
  --plan auto|free|paid The Cloudflare plan of the account. auto (the default of add) takes
                        the plan that usage.check detects; free or paid sets it by hand
  --token-env <NAME>    The variable that holds the read token of this account
                        (default: CLOUDFLARE_API_TOKEN). flarealoy stores the name, never the token.
  --limit <metric>=<n|default>
                        Set the daily limit of one usage metric for this account, such as
                        hyperdrive.queries=200000; default goes back to the plan limit.
                        Repeat it for more metrics. The metrics: ${METRICS.map((m) => m.id).join(', ')}
  -h, --help            Show this help`;

/**
 * One `account list` line: account ID, plan, plan source, token variable, label, then when the
 * account has them: `detected <plan>`, `period end <YYYY-MM-DD>`,
 * `limits <metric>=<n>[,<metric>=<n>]`, and `plan error: <text>` last, as the text has spaces.
 */
export function accountLine(account: Account): string {
  const overrides = parseOverrides(account.limits);
  const limits = METRICS.filter((m) => overrides[m.id] !== undefined).map((m) => `${m.id}=${overrides[m.id]}`);
  const fields = [account.accountId, account.plan, account.planSource, tokenVariable(account), account.label];
  if (account.detectedPlan !== null) fields.push(`detected ${account.detectedPlan}`);
  if (account.periodEnd !== null) fields.push(`period end ${account.periodEnd.slice(0, 10)}`);
  if (limits.length > 0) fields.push(`limits ${limits.join(',')}`);
  if (account.planError !== null) fields.push(`plan error: ${account.planError}`);
  return fields.join('  ');
}

/** Runs `flarealoy account <command>` and returns the exit code. */
export async function runAccount(argv: string[], env: Record<string, string | undefined>, io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        label: { type: 'string' },
        plan: { type: 'string' },
        'token-env': { type: 'string' },
        limit: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    io.err((error as Error).message);
    io.err(ACCOUNT_USAGE);
    return 2;
  }
  const [command, ...rest] = parsed.positionals;
  if (parsed.values.help) {
    io.out(ACCOUNT_USAGE);
    return 0;
  }
  const { label, plan, 'token-env': tokenEnv, limit } = parsed.values;
  const noOptions = (name: string): boolean => {
    if (label === undefined && plan === undefined && tokenEnv === undefined && limit === undefined) return true;
    io.err(`account ${name} takes no options`);
    return false;
  };

  try {
    // Check the arguments before the database opens, so a usage error needs no file.
    let act: (accounts: AccountStore) => void;
    switch (command) {
      case 'add': {
        if (rest.length !== 1 || rest[0] === undefined) {
          io.err('account add takes one account ID');
          return 2;
        }
        if (label === undefined) {
          io.err('account add needs --label');
          return 2;
        }
        if (limit !== undefined) {
          io.err('account add takes no --limit; add the account, then run flarealoy account set --limit');
          return 2;
        }
        // An auto account starts as free until usage.check detects its plan.
        const { plan: chosen = 'free', planSource } = checkPlanChoice(plan ?? 'auto');
        const account = { accountId: checkAccountId(rest[0]), label: checkLabel(label), plan: chosen, planSource, tokenEnv: tokenEnv === undefined ? null : checkTokenEnv(tokenEnv) };
        act = (accounts) => {
          const added = accounts.add(account);
          io.out(`added account ${added.accountId} (${added.plan} ${added.planSource}, reads ${tokenVariable(added)})`);
        };
        break;
      }
      case 'list': {
        if (rest.length > 0) {
          io.err(`account list takes no arguments, got: ${rest.join(' ')}`);
          return 2;
        }
        if (!noOptions('list')) return 2;
        act = (accounts) => {
          const all = accounts.list();
          if (all.length === 0) io.out('no accounts');
          for (const account of all) io.out(accountLine(account));
        };
        break;
      }
      case 'set': {
        if (rest.length !== 1 || rest[0] === undefined) {
          io.err('account set takes one account ID');
          return 2;
        }
        const accountId = checkAccountId(rest[0]);
        const change: AccountChange = {};
        if (label !== undefined) change.label = checkLabel(label);
        if (plan !== undefined) Object.assign(change, checkPlanChoice(plan));
        if (tokenEnv !== undefined) change.tokenEnv = checkTokenEnv(tokenEnv);
        // Check the specs once on no overrides, so a bad spec stops before the database opens.
        if (limit !== undefined) applyLimitSpecs(null, limit);
        if (Object.keys(change).length === 0 && limit === undefined) {
          io.err('account set needs --label, --plan, --token-env or --limit');
          return 2;
        }
        act = (accounts) => {
          // A change from manual to auto also clears the check time (planChoiceChange).
          const current = accounts.get(accountId);
          if (plan !== undefined && current !== undefined) Object.assign(change, planChoiceChange(current, plan));
          if (limit !== undefined) change.limits = applyLimitSpecs(accounts.get(accountId)?.limits ?? null, limit);
          const changed = accounts.set(accountId, change);
          io.out(`changed account ${changed.accountId}: ${accountLine(changed)}`);
        };
        break;
      }
      case 'remove': {
        if (rest.length !== 1 || rest[0] === undefined) {
          io.err('account remove takes one account ID');
          return 2;
        }
        if (!noOptions('remove')) return 2;
        const accountId = checkAccountId(rest[0]);
        act = (accounts) => {
          accounts.remove(accountId);
          io.out(`removed account ${accountId}`);
        };
        break;
      }
      case undefined:
        io.err(ACCOUNT_USAGE);
        return 2;
      default:
        io.err(`unknown account command: ${command}`);
        io.err(ACCOUNT_USAGE);
        return 2;
    }

    // A dynamic import, so node:sqlite loads only after main.ts filters its warning.
    const { openDatabase, resolveDbPath } = await import('../node/sqlite-store.js');
    const { accountStore } = await import('../node/accounts-store.js');
    const db = openDatabase(resolveDbPath(env));
    try {
      act(accountStore(db));
    } finally {
      db.close();
    }
    return 0;
  } catch (error) {
    if (error instanceof AccountError || error instanceof StoreError) {
      io.err(error.message);
      return 2;
    }
    io.err(`error: ${(error as Error).message ?? String(error)}`);
    return 2;
  }
}
