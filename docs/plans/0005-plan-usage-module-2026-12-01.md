# Plan: the usage module
Grilled: 2026-12-01

## Context

On 2026-11-24 a production Worker on a Free plan account used the Hyperdrive limit of 100,000 queries per day. Cloudflare blocked Hyperdrive queries until 00:00 UTC, and nothing alerted the owner. Cloudflare has no built-in alert for Free plan limits. Plan 0004 built the platform for this module: accounts, the read token, the notifier, the scheduler and `flarealoy run`. This plan builds the `usage` module on that platform.

The spike on 2026-12-01 answered the open question of plan 0004 and IDEA.md:

- `hyperdriveQueriesAdaptiveGroups` in the GraphQL Analytics API returns the daily total with the current read token. The total for 2026-11-24 (116,163) matches the dashboard (owner check, 2026-12-01).
- The data is 2 to 3 minutes late: at 10:29:45 UTC the newest minute was 10:27.
- The total goes above the limit, so it counts the queries that Cloudflare blocked.
- GraphQL keeps Hyperdrive data for 32 days (`notOlderThan` 2,764,800 seconds) and Workers and KV data for 90 days.
- One query for Hyperdrive, Workers and KV of one account has a GraphQL cost of 111 and works.
- On 2026-11-23 the account reached 94,311 (94%). On 2026-11-24 it crossed 70% in the 09:00 UTC hour, 90% in the 12:00 hour and 100% in the 13:00 hour.
- In the same week, Workers requests reached 21% and KV writes reached 15% of their daily limits. D1 had no data.

- Concept: a `usage` module that reads the usage of each account every 15 minutes, keeps the samples, and alerts before an account reaches a plan limit.
- Problem: a Free plan limit blocks a production service with no warning.
- User: the owner, for every Cloudflare account in `core_accounts`.
- Goal behind the request: no Free plan limit blocks a service before the owner knows about it, and the samples give the web monitor (plan 0006) its data.
- Target: in a replay of the 2026-11-24 Hyperdrive curve, the first alert goes out at least 4 hours before the curve reaches 100,000, and the 90% alert goes out before it reaches 100,000 (proposed; baseline: the hourly totals of 2026-11-24 above).

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Order | The usage module comes before the web monitor (plan 0006). The web monitor reads the samples that this module keeps. Owner pick, 2026-12-01. |
| Metrics, version 1 | Phase 1 to 4 ship Hyperdrive queries from end to end. Phase 5 adds Workers requests, KV reads, KV writes, KV deletes and KV lists to the same limits table. D1, Durable Objects and R2 wait until an account uses them. Owner accepted the recommendation, 2026-12-01. |
| Limits table | A pure table in `src/modules/usage/core/limits.ts`: metric id, label, GraphQL dataset, Free plan limit, period. Every version 1 metric has the period `day`, which resets at 00:00 UTC. The ids are `hyperdrive.queries`, `workers.requests`, `kv.reads`, `kv.writes`, `kv.deletes`, `kv.lists`. Each row names its source page in the Cloudflare docs and the date it was checked. |
| Alerts | One alert at 70%, one at 90% and one at 100% of the limit, plus one projection alert, each once per account, metric and UTC day. Owner accepted the recommendation, 2026-12-01. |
| Several levels in one run | When one run finds more than one level due for an account and metric, one message goes out with the highest level, and the projection goes in its body, for example `Hyperdrive 91% (91,204 / 100,000), projected 132,000 at 00:00 UTC`. Every due key is recorded, so no lower level goes out later that day. Grill Q2, 2026-12-01. |
| 100% alert text | The 100% alert says that Cloudflare blocks the metric until 00:00 UTC and gives the time left, because the count includes blocked queries. Grill Q8 default. |
| Labels in messages | The alert text names the account label, as the security alerts name the zone. Grill Q10 default. |
| Projection | The rate is the count in the last 60 minutes of data, to the newest minute the API returns. The projected total is the current total plus the rate times the minutes to 00:00 UTC. The projection alert goes out when the projected total is at or above the limit and the current total is at least 25% of the limit. The minimum stops false alerts from one busy hour early in the day. Grill Q1, 2026-12-01. |
| Dedupe keys | `usage:<account-id>:<metric>:<YYYY-MM-DD>:<level>`, where level is `70`, `90`, `100` or `projection`. They use `sendAlert` and `core_alerts`. A new UTC day gives new keys, so the alerts go out again the next day. |
| Error alerts | A failed read for an account (for example an expired token or a GraphQL error) sends one alert with the key `usage.error:<account-id>`. A later successful read releases the key and sends one "usage reads work again" alert, as the security drift job does for "back in sync". A token that fails for several accounts gives one alert for each account. Grill Q9 default. |
| No alert at the reset | The 00:00 UTC reset sends no "back under the limit" alert. Grill Q7 default. |
| Paid accounts | An account with plan `paid` gets no checks, unless it has a limit override for a metric. Workers Paid has no Hyperdrive query limit. Owner accepted the recommendation, 2026-12-01. |
| Limit overrides | `core_accounts.limits` holds a JSON object from metric id to a positive integer, for example `{"hyperdrive.queries": 200000}`. `flarealoy account set <id> --limit <metric>=<n>` sets one, and `--limit <metric>=default` removes one. An unknown metric id stops the command with exit code 2. The column exists since core migration 3, so no migration is necessary. |
| Samples | A `usage_samples` table: `id`, `account_id`, `metric`, `day` (the UTC date of the period), `sampled_at`, `data_until` (the newest minute the API returned; the charts use it as the time of the point), `used`, `limit_value`. The job writes one row for each account and metric in each run. `used` is the total of the day up to `data_until`. Grill Q5, 2026-12-01. |
| Closing sample | The first run after 00:00 UTC also reads the final total of the previous day and stores it as the last sample of that day, so no day in the chart ends up to 15 minutes short. Grill Q11 default. |
| No backfill | The history starts on the deploy day. The job does not read the days before its first run. Grill Q3, owner pick, 2026-12-01. |
| Count accuracy | The job uses the GraphQL counts as they are. The adaptive datasets can sample, but the 2026-11-24 total matched the dashboard. Grill Q12 default. |
| Retention | The job deletes samples older than 90 days in each run. `FLAREALOY_USAGE_RETENTION` changes it, for example `30d`. Owner pick, 2026-12-01. At one row every 15 minutes, 90 days is about 8,640 rows for each account and metric. |
| Export | `usage_samples` is a registered module table, so `flarealoy export` carries the usage history. The alert keys stay run state in `core_alerts`, as today. |
| Job | `usage.check` runs every 15 minutes. `FLAREALOY_USAGE_CHECK_INTERVAL` changes it; `off` drops it. One GraphQL request for each account reads every metric of the account. It sends `X-Rate-Limit-Type: account-based`. |
| Dead service | After each successful `usage.check` run, the job sends a GET to `FLAREALOY_USAGE_HEARTBEAT_URL` (an Uptime Kuma or Gatus push URL). When the variable is not set, the job sends nothing. Uptime Kuma alerts the owner when the pushes stop. One URL for `usage.check` only; other jobs get none. Owner accepted the recommendation, 2026-12-01; scope is grill Q6 default. |
| `usage check` command | `flarealoy usage check [<account-id>]` reads the live usage and prints one table: account label, metric, used, limit, percent, projected total, and the time to the reset. It writes no sample and sends no alert. A paid account without overrides gets one row that says `paid plan, no limits`. Exit code 0 when every read works, 1 when a read fails. Grill Q14 default for the paid row. |
| GraphQL client | Plain `fetch` to `https://api.cloudflare.com/client/v4/graphql`, behind a `UsageApi` port in `src/modules/usage/core/`. The query builder and the response parser are pure. The Node adapter gives `fetch`. |
| Folder layout | `src/modules/usage/{core,node,cli}/`, as the security module. Tests go to `test/usage/`. |
| Test environment | Every test, build and Docker command of the build runs under `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN`, because the shell on the dev box exports a real token. No command prints the environment. Grill Q15 default. |
| Live read-only check | The build agent may run `flarealoy usage check` with the owner's read token in Phase 2 and Phase 5. The output stays out of the repo, commits and PR bodies, because it names client accounts. Owner pick, grill Q16, 2026-12-01. |
| Rollback | The README gives two steps: first, restore the Dokploy volume backup from before the deploy; second, a SQL step that drops `usage_samples` and deletes the `schema_version.usage` key, so the previous image opens the file and keeps the security data written after the deploy. Grill Q4, owner pick, 2026-12-01. |
| Tests | Vitest, as today. GraphQL responses are JSON fixtures with an example account ID (32 hex characters, not a real account). The job tests use a fake clock, a fake `UsageApi`, the fake notifier and an in-memory database. The replay test feeds a 15-minute curve shaped like 2026-11-24 to the job. |

## Approach

The module follows the security module. The pure parts go in `src/modules/usage/core/` and the Node parts go in `src/modules/usage/node/`. It reuses:

- `src/core/accounts.ts` and `src/node/accounts-store.ts` for the account list, the plan and the `limits` column.
- `src/core/tokens.ts` (`requireRead` with the account `tokenEnv`) for the token of each account.
- `src/core/notifier.ts` (`sendAlert`) and `src/node/alert-log.ts` for the alerts and their dedupe keys.
- `src/core/scheduler.ts` (`parseInterval`, `Job`) and `src/node/jobs.ts` (`registeredJobs`) for the job.
- `src/core/store.ts` (`StoreModule`) and `src/node/modules.ts` (`MODULES`) for the `usage_samples` migration and export.
- `src/modules/security/node/jobs.ts` and `src/modules/security/core/drift-job.ts` as the model for the job, the channel lookup and the "back to normal" alert.

Rejected: Workers Paid for every production account ($5 per month each). It removes the Hyperdrive limit and makes the alert unnecessary for that account, but the owner keeps the account on the Free plan. It stays an option for the owner, outside this plan. Rejected: Cloudflare Monitors. The docs do not say that they can read Hyperdrive usage, and they give no Flarealoy history for the web monitor.

### Phase 1: limits table, query and alert math (#24)

- Add `src/modules/usage/core/limits.ts` with the Hyperdrive row, and `limitsFor(account)`: the plan limits with the account overrides, and no metrics for a paid account without overrides.
- Add `src/modules/usage/core/query.ts`: the GraphQL query text for one account and one UTC day, and the parser that gives the day total and the count of the last 60 minutes of data for each metric. A GraphQL `errors` array or a missing account becomes a `UsageError`.
- Add `src/modules/usage/core/evaluate.ts`: from a reading, a limit and the time, the percent, the projected total, and the alerts due (70, 90, 100, projection), each with its dedupe key and text.
- Add `src/modules/usage/core/` to the purity check scope (it is under `src/modules/*/core/`, so check that the test picks it up).

Done when: `pnpm test test/usage` passes, with tests for an account under 70%, at each level, over the limit, a projection at or above the limit, no projection alert under 25% of the limit, one message with the highest level when several are due, a paid account with and without an override, a GraphQL error response, and the day boundary at 00:00 UTC; `pnpm test test/core/purity.test.ts` passes.

### Phase 2: `flarealoy usage check` (#24)

- Add the Node `UsageApi` adapter with `fetch`, the account-based rate limit header and the abort signal.
- Add `src/modules/usage/cli/run.ts` with `usage check [<account-id>]` and `usage --help`, and route `usage` in `src/cli/run.ts`. Add `usage <command>` to the top-level help.
- Print one table: account label, metric, used, limit, percent, projected, resets in. A failed read prints the account and the error on stderr.

Done when: a CLI test with a fake `fetch` shows the table for two accounts and exit code 0; a second test with a GraphQL error shows exit code 1 and the error on stderr; `flarealoy usage check` with the real read token prints a Hyperdrive row for each Free plan account (a read-only check that the agent can run; do not paste account names into the repo).

### Phase 3: samples table and limit overrides (#24)

- Add the `usage` store module: migration 1 creates `usage_samples` (with `data_until`) and an index on `(account_id, metric, day)`. Register it in `src/node/modules.ts`.
- Add the rollback SQL to the README, and a test that runs it.
- Add the `--limit <metric>=<n|default>` option to `account set`, with the check against the metric ids of the limits table, and show the overrides in `account list`.

Done when: `pnpm test` passes with tests for the migration on a new file and on a file at the current version, an export and import round trip that carries `usage_samples`, `account set --limit hyperdrive.queries=200000` then `account list` showing the override, `--limit hyperdrive.queries=default` removing it, `--limit nope=1` exiting 2, and a test that runs the rollback SQL on a file with usage data, then opens it with only the core and security modules registered.

### Phase 4: the `usage.check` job (#24)

- Add `src/modules/usage/core/check-job.ts`: for each account, read, write the samples, send the alerts due, handle the error key and its release, and delete the samples past the retention.
- Add `src/modules/usage/node/jobs.ts` with `usage.check` on `FLAREALOY_USAGE_CHECK_INTERVAL` (default `15m`), the retention variable and the heartbeat GET. Register it in `src/node/jobs.ts`.
- A failed account does not stop the other accounts. The run fails (an error run line) when any account fails or an alert cannot go out, after the samples of the other accounts are written.
- Add the new variables to `docker-compose.yml`, the top-level help and the README environment table.

Done when: `pnpm test` passes with job tests for one alert per level per day, no repeat in the same day, new alerts on the next UTC day, the error alert once and its release, retention, the heartbeat only after a successful run, the closing sample of the previous day in the first run after 00:00 UTC, `data_until` from the newest minute in the response, and the replay test: on the 2026-11-24 shaped curve the first alert goes out at least 4 hours before the curve reaches 100,000 and the 90% alert goes out before it reaches 100,000.

### Phase 5: Workers and KV metrics (#24)

- Add the rows `workers.requests`, `kv.reads`, `kv.writes`, `kv.deletes` and `kv.lists` to the limits table, with their source pages and check dates.
- Extend the query and the parser to read them in the same request as Hyperdrive.

Done when: `pnpm test` passes with parser tests for each new dataset from fixtures; `flarealoy usage check` with the real read token prints the six metrics for each Free plan account; `pnpm typecheck` and `pnpm build` pass.

## Migration and rollback

Phase 3 adds the `usage` module with migration 1, which creates `usage_samples` and its index in one transaction. It adds the key `schema_version.usage` to `meta`. No existing table changes, and the limit overrides use the existing `core_accounts.limits` column.

A build without the usage module refuses a file that holds `schema_version.usage` (`src/node/sqlite-store.ts`, the "module this build does not have" check). So the previous image alone is no rollback. The README gives two steps:

1. Restore the Dokploy volume backup from before the deploy. This loses every write after the backup.
2. Or run the rollback SQL in the container, then deploy the previous image. The SQL drops `usage_samples` and deletes the `schema_version.usage` key in one transaction. It keeps the security data and the accounts written after the deploy. The limit overrides stay in `core_accounts.limits`, and the previous build ignores them.

## Open questions

None. The grill on 2026-12-01 settled every open question of the draft, with no deferred decision.

## Non-goals

- The web monitor page. Plan 0006 owns it.
- D1, Durable Objects and R2 limits. They come when an account uses them.
- A backfill of the days before the first run. The history starts on the deploy day.
- Cost estimates for paid accounts, and a usage breakdown for each Worker.
- Account discovery from the token. The owner adds each account with `flarealoy account add`.
- The deploy. The owner turns on the job on the server with the Dokploy values, as in issue #15.
