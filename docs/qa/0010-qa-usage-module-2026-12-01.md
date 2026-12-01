# QA Plan: the usage module (plan limit alerts)

_Generated 2026-12-01 · updated 2026-12-01 · against `42b92f9` (clean) · covers issue #24: `flarealoy usage check`, the `usage.check` job, the `usage_samples` table, `account set --limit`, and the six Free plan metrics_

## Summary
- The `usage` module reads the daily usage of each Cloudflare account, keeps samples, and sends ntfy alerts before an account reaches a Free plan limit.
- It works when the alerts go out at 70%, 90%, 100% and on a projection, once per account, metric and UTC day, and when `usage check` prints the live usage.

## Environment
True for the whole plan. Do this once, before Scenario 1.

- Branch under test: `issue-24-alert-before-an-account-reaches-a-free-plan-limit` at `42b92f9`.
- Use a test ntfy topic on your phone. Do not use the production topic.
- Use a new database file outside every repo. The commands below use `/tmp/flarealoy-qa.sqlite`.
- Screenshots: none. This change has no screen, so no browser driver ran.

Build the CLI with:

```sh
pnpm install && pnpm build
```

- [ ] Environment ready

## Test cases at a glance

Priority legend: 🔴 Critical · 🟡 Normal · 🟢 Low

| # | Scenario | Test case | Priority |
|------|----------|-----------|----------|
| TC-1.1 | 1: A test ntfy topic on your phone | The alert texts read well on a phone | 🟡 Normal |

## Scenario 1: A test ntfy topic on your phone

**Setup.** Run once, for every case in this scenario.

1. Subscribe to a new test topic in the ntfy app on your phone.
2. Set the topic in your shell. Replace the value with your test topic.

```sh
export FLAREALOY_NTFY_TOPIC=flarealoy-qa-change-me
```

3. Send the test alert to make sure that the channel works.

```sh
FLAREALOY_DB=/tmp/flarealoy-qa.sqlite node dist/cli/main.js init && FLAREALOY_DB=/tmp/flarealoy-qa.sqlite node dist/cli/main.js test-alert
```

- [ ] Setup complete

### TC-1.1: The alert texts read well on a phone  ·  🟡 Normal

**Goal.** The owner understands each usage alert from its ntfy title and body alone.

**Steps**

1. Read the sample texts below. The agent printed them from the build at `42b92f9` for an example account.

   ```text
   [warning] Example free: Hyperdrive queries projected over the limit
     Hyperdrive queries 31% (31,000 / 100,000) on Example free, projected 149,800 at 00:00 UTC. The limit resets at 00:00 UTC, in 19h 48m.
   [info] Example free: Hyperdrive queries at 71%
     Hyperdrive queries 71% (71,204 / 100,000) on Example free, projected 169,204 at 00:00 UTC. The limit resets at 00:00 UTC, in 14h 0m.
   [warning] Example free: Hyperdrive queries at 91%
     Hyperdrive queries 91% (91,204 / 100,000) on Example free, projected 170,537 at 00:00 UTC. The limit resets at 00:00 UTC, in 11h 20m.
   [critical] Example free: Hyperdrive queries at the limit
     Hyperdrive queries 100% (100,512 / 100,000) on Example free. Cloudflare blocks Hyperdrive queries on Example free until 00:00 UTC, in 10h 5m. The count includes blocked queries.
   [warning] Example free: usage reads fail
     flarealoy could not read the usage of Example free (0123456789abcdef0123456789abcdef): GraphQL: authentication error
   [info] Example free: usage reads work again
     flarealoy reads the usage of Example free (0123456789abcdef0123456789abcdef) again.
   ```

   - [ ] Each title tells you the account, the metric and the risk without the body
   - [ ] Each body tells you what to do next and how long until the reset
     - the 100% text: is the "blocks" sentence clear, and is the metric name written correctly
     - the projection text: is "projected over the limit" clear when the percent is still low
2. When the server runs this build with your test topic, wait for a real `usage.check` alert, or use the production alerts after the deploy.
   - [ ] The ntfy priority matches the risk: 70% default, projection and 90% high, 100% urgent

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

**Reset.** Run after every case above.

```sh
rm -f /tmp/flarealoy-qa.sqlite
```

## Automated verification (by AI agent)
_Checks the agent ran itself. No action needed from the tester; listed here for context and sign-off._

Commands run (one per block; chain with `&&` when they must run together):

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm test
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm typecheck
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm build
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm exec vitest run test/usage test/core/purity.test.ts --reporter=verbose
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN bash qa.sh "$SCRATCH"
```

`qa.sh` ran at `4208a79` and again at `42b92f9` with the same output. It runs the CLI commands below against a new database file in the session scratchpad, with no Cloudflare token in the environment. The live check ran `node dist/cli/main.js usage check` with the owner's read token against a scratch database outside the repo. Its output names client accounts, so only its shape is recorded here.

- ✅ `pnpm test` at `42b92f9` (clean) → exit 0, 35 files, 493 tests passed.
- ✅ `pnpm typecheck` at `42b92f9` → exit 0.
- ✅ `pnpm build` at `42b92f9` → exit 0.
- ✅ `pnpm check:private` at `4208a79` with the 4 real account IDs and names as `FLAREALOY_PRIVATE_STRINGS` → `No private strings in 152 files (8 strings checked).`
- ✅ C1 limits table → `test/usage/limits.test.ts`: "has the Hyperdrive row with its source page and check date", "applies an override to a free account", "gives no metric to a paid account without overrides", "gives a paid account only its overridden metrics".
- ✅ C2 query and parser → `test/usage/query.test.ts`: "gives the day total, the count of the last 60 minutes and the newest minute", "turns a GraphQL errors array into a UsageError", "turns an empty accounts array into a UsageError".
- ✅ C3 evaluate → `test/usage/evaluate.test.ts`: under 70%, 70, 90, every level at and over the limit, projection exactly at the limit, no projection under 25%, one message with the highest level and every due key, paid with an override; the 00:00 UTC boundary (minutes to the reset, the day in the key). At `42b92f9`, "keeps the metric name as the table writes it, and names its unit in the block text" checks the 100% text of `kv.writes`. `test/usage/limits.test.ts` covers paid without an override.
- ✅ C4 purity → `test/core/purity.test.ts` "scans the platform core and every module core" includes `modules/usage/core`; every usage core file passes "uses no Node-only API".
- ✅ C5 `usage check` table → `test/usage/check-cli.test.ts` "prints one table for two accounts and exits 0" and "gives a paid account without overrides one row and no read". CLI on the scratch database: header `ACCOUNT  METRIC  USED  LIMIT  PERCENT  PROJECTED  RESETS IN`, row `Example paid  paid plan, no limits`, exit 0 for `usage check fedcba9876543210fedcba9876543210`.
- ✅ C6 exit codes → `check-cli.test.ts` "prints a GraphQL error on stderr, still prints the other account, and exits 1". CLI with no token: stderr `Example free (0123456789abcdef0123456789abcdef): CLOUDFLARE_API_TOKEN is not set; ...`, the paid row still prints, exit 1. Unknown account ID → `no account 11111111111111111111111111111111; list them with flarealoy account list`, exit 2.
- ✅ C7 top-level help → `flarealoy --help` prints `usage <command>     Alert before an account reaches a Cloudflare plan limit` and `Run flarealoy usage --help for the usage commands.`
- ✅ C8 live check at `c5ebba5` → exit 0, one Hyperdrive row for each of the 4 accounts the read token reads, empty stderr.
- ✅ C9 migration → `test/usage/store.test.ts` "migration 1 on a new file creates usage_samples, its index and the version key" and "migration 1 on a file at the current version of the base build keeps its data".
- ✅ C10 export and import → `store.test.ts` "carry usage_samples, and the export names the usage schema version". CLI export → `{"core":5,"security":1,"usage":1}` and the tables end with `usage_samples`.
- ✅ C11 limit overrides → CLI: `account set ... --limit hyperdrive.queries=200000` then `account list` shows `Example free  limits hyperdrive.queries=200000`; `=default` removes it; `--limit nope=1` → `unknown metric: nope; the metrics are hyperdrive.queries, workers.requests, kv.reads, kv.writes, kv.deletes, kv.lists`, exit 2; `--limit kv.writes=0` → exit 2.
- ✅ C12 rollback → `store.test.ts` "the README holds USAGE_ROLLBACK_SQL verbatim" and "the README command runs the SQL on a file with usage data, and the base build then opens it" (opened with `modules: [securityModule]` only).
- ✅ C13 to C15 job → `test/usage/check-job.test.ts`: one alert per level per day, none again the same day, new ones the next UTC day; the error alert once, then the recovery alert and the release; the other accounts after a failed one, with the run failing after their samples; retention at 90 days by default; the heartbeat only after a successful run, and the host only in its error; the closing sample of the previous day after 00:00 UTC; `data_until` from the newest minute.
- ✅ C16 replay → `test/usage/replay.test.ts` passes: the first alert (projection) at 04:15 UTC, the 70% alert at 10:00, the 90% alert at 12:45, the 100% alert at 14:00; the curve reaches 100,000 at 13:52. The first alert is 9 h 37 min early; the 90% alert is 67 min early.
- ✅ C17 variables → `docker-compose.yml` lines 20, 22 and 25 hold `FLAREALOY_USAGE_CHECK_INTERVAL` (`15m`), `FLAREALOY_USAGE_RETENTION` (`90d`) and `FLAREALOY_USAGE_HEARTBEAT_URL`; `flarealoy --help` lists all three; the README environment tables list them. `FLAREALOY_USAGE_RETENTION=off flarealoy run` → exit 2 with `FLAREALOY_USAGE_RETENTION must be a period such as 30d or 90d; got: off`.
- ✅ C18 Workers and KV rows → `limits.test.ts` "has the Workers and KV rows with their source pages and check date": 100,000 Workers requests, 100,000 KV reads, 1,000 KV writes, deletes and lists, checked 2026-12-01.
- ✅ C19 one request → `query.test.ts` "reads all six metrics of an account in one query" and "reads all six metrics, with KV split by its actionType aliases and Workers from sum.requests".
- ✅ C20 live check at `4208a79` → exit 0, 24 rows (6 metrics for each of 4 accounts), empty stderr. The KV rows show nonzero reads and writes where the GraphQL probe found them.
- ✅ C21 → typecheck, test and build pass (above).

## Not covered / needs human judgment
- The real ntfy delivery on a phone: the agent used a fake notifier. TC-1.1 covers it.
- The `usage.check` job on the server over a whole UTC day. The owner turns on the job on the server (issue #15); the replay test stands in for it.
- The README rollback with Docker on the server. The test runs the same `node -e` script and SQL on a local file; it does not run `docker run --volumes-from`.

## Overall result
_Tick one when you finish the run, or skip the ticks. Report each failure in the agent session or as a PR comment, and the agent records it here._

- [ ] Pass: every case passed
- [ ] Fail: at least one case failed
- [ ] Partial: cases were skipped or not reached
