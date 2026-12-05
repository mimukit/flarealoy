# Plan: Paid account usage and plan detection
Grilled: 2026-12-05

## Context

The `usage` module measures every account against the Workers Free daily limits, unless the account has `plan = paid` in `core_accounts`. A paid account without overrides gets no checks at all (plan 0005, "Paid accounts"). The plan value is set by hand with `flarealoy account set --plan`, so it goes stale when the owner changes a subscription in the Cloudflare dashboard.

The owner moved one account to Workers Paid, but the stored plan stayed `free`. On the night of 2026-12-04 the `usage.check` job sent a Hyperdrive alert at 44% of the Free limit of 100,000 queries a day, although Workers Paid has no Hyperdrive query limit. On 2026-12-05 the account was set to `paid` by hand, which stopped the false alerts and also stopped all usage tracking for it.

The usage module also watches only Workers, KV and Hyperdrive. D1, Durable Objects (DO) and Queues have Free daily limits too, and Cloudflare blocks the operation type that passes one.

Limits, from the Cloudflare pricing pages of Workers, D1, Durable Objects and Queues (checked 2026-12-05). Free limits are daily and reset at 00:00 UTC, except storage, which is a total cap. Paid amounts are included per billing period, and usage above them costs the overage price:

| Metric | Free (per day) | Paid included (per period) | Paid overage |
|---|---|---|---|
| Workers requests | 100,000 | 10,000,000 | $0.30 per million |
| Workers CPU time | none | 30,000,000 ms | $0.02 per million ms |
| KV reads | 100,000 | 10,000,000 | $0.50 per million |
| KV writes | 1,000 | 1,000,000 | $5.00 per million |
| KV deletes | 1,000 | 1,000,000 | $5.00 per million |
| KV lists | 1,000 | 1,000,000 | $5.00 per million |
| Hyperdrive queries | 100,000 | unlimited | none |
| D1 rows read | 5,000,000 | 25,000,000,000 | $0.001 per million |
| D1 rows written | 100,000 | 50,000,000 | $1.00 per million |
| D1 storage | 5 GB total | 5 GB | $0.75 per GB-month |
| DO requests | 100,000 | 1,000,000 | $0.15 per million |
| DO duration | 13,000 GB-s | 400,000 GB-s | $12.50 per million GB-s |
| DO SQLite rows read | 5,000,000 | 25,000,000,000 | $0.001 per million |
| DO SQLite rows written | 100,000 | 50,000,000 | $1.00 per million |
| DO stored data | 5 GB total | 5 GB | $0.20 per GB-month |
| Queues operations | 10,000 | 1,000,000 | $0.40 per million |

Facts checked on the live service on 2026-12-05:

- `GET /accounts/{id}/subscriptions` works with the `flarealoy-read` token after the owner added the Account permission "Billing: Read". Without it, the endpoint answers 403.
- The paid account has a subscription with `rate_plan.id = "workers_paid"`, `state = "Paid"`, `frequency = "monthly"`, `current_period_start = 2026-11-23T00:00:00Z` and `current_period_end = 2026-12-23T00:00:00Z`. The other two accounts have only `free` (zone scope), `r2_paid` and `teams_free` subscriptions.
- The GraphQL settings give `maxDuration` 2,764,800 s (32 days) for `workersInvocationsAdaptive`, `kvOperationsAdaptiveGroups`, `hyperdriveQueriesAdaptiveGroups` and `d1AnalyticsAdaptiveGroups`, so one query covers one billing period. `notOlderThan` is 32 days for Hyperdrive and 90 days for the others. `maxNumberOfFields` is 30 (35 for Workers).
- These fields answer without errors: `workersInvocationsAdaptive { sum { requests cpuTimeUs } }`, `d1AnalyticsAdaptiveGroups { sum { rowsRead rowsWritten } }` (filter on `datetimeHour`), `d1StorageAdaptiveGroups { max { databaseSizeBytes } }`, `durableObjectsInvocationsAdaptiveGroups { sum { requests } }`, `durableObjectsPeriodicGroups { sum { duration rowsRead rowsWritten } }` (filter on `datetimeMinute`), `durableObjectsStorageGroups { max { storedBytes } }`, `queueMessageOperationsAdaptiveGroups { sum { billableOperations } }`.
- Usage of the new products today: only the paid account uses them (D1 storage 73,728 bytes with no queries in the period, Queues 263 operations since 2026-11-23, no DO usage). Workers since 2026-11-23: 11,286 requests and 872,247,803 µs of CPU time.

Goal: flarealoy knows by itself which accounts are on Workers Paid, measures each account against the limits of its real plan for every Workers platform product the owner uses, and warns the owner before a free account is blocked or a paid account starts to cost more than the $5 base price.

Target: zero Free plan alerts for an account with an active `workers_paid` subscription, and the stored plan follows a dashboard change within one `usage.check` run (15 minutes at the default interval). Both are checked in tests with recorded API responses; the 15-minute delay is measured after release on the next real plan change.

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Detection source | `GET /accounts/{id}/subscriptions` with the read token, on every `usage.check` run (3 accounts × 96 runs is 288 calls a day, far below the rate limit). An account is paid when one subscription has `rate_plan.id = "workers_paid"` and a paid state; every other answer that lists subscriptions makes it free. Checked live 2026-12-05. |
| Paid states | `Paid`, `Provisioned`, `Trial` and `AwaitingPayment` count as paid. `Cancelled`, `Failed` and `Expired` count as free. Grill Q1. |
| Token permission | The read token needs the Account permission "Billing: Read" in addition to "Account Analytics: Read". The owner added it on 2026-12-05. The README token section lists it. |
| Plan source and detected plan | Each account stores the effective `plan`, a `plan_source` (`auto` or `manual`) and a `detected_plan` (or null). Detection runs for every account, manual ones too; for `auto` accounts it also sets `plan`. The owner sets the source with the CLI or the web Settings tab, and `--plan auto` goes back to detection. Grill Q16. |
| Detection fails | A 403, a network error or an unknown answer keeps the stored plan and period and sets `plan_error`. The job sends one `warning` alert for each error episode (dedupe key `plan.error:<account-id>`), with no recovery alert; the key is released when a read works. Grill Q10 (default). |
| Plan change alert | When detection changes the plan of an `auto` account, the job sends one `info` alert: "<label>: plan changed to Paid" (or Free), dedupe key `plan:<account-id>:<plan>:<YYYY-MM-DD>`. |
| Paid period | The paid limits count from `current_period_start` to `current_period_end` of the `workers_paid` subscription, as Cloudflare gives them, also in the first period after an upgrade. The calendar month is the fallback when no period is known. A period longer than 32 days reads from `period_end - 32d` and marks the total as partial. Grill Q11, Q12 (defaults). |
| Alert severity | The same levels and severities on both plans: 70% `info`, 90% `warning`, 100% `critical`, projection `warning`. A paid alert speaks of the included amount and gives the estimated overage cost; it never says that Cloudflare blocks traffic. Grill Q2. |
| Hyperdrive on paid | No limit. The overview and the account page show the period total without a meter. |
| Products in scope | Workers (requests, CPU time), KV (4 actions), Hyperdrive, D1 (rows read, rows written, storage), Durable Objects (requests, duration, SQLite rows read, rows written, stored data) and Queues (operations). Grill Q3. |
| Storage metrics | D1 storage and DO stored data are gauges (the newest `max` value), measured against 5 GB on both plans with the same levels. Each level alerts once for each UTC day while the gauge stays above it. Grill Q13, Q24 (default). |
| Workers CPU time | `workers.cpu`, `sum.cpuTimeUs` / 1000 as ms. A paid limit only; the Free plan has no daily CPU total. |
| Query shape | One GraphQL request for each product (Workers, KV, Hyperdrive, D1, DO, Queues), because 3 aliases for 16 metrics pass the 30-field cap. Each metric row names its dataset, its filter time field (`datetime`, `datetimeHour` or `datetimeMinute`) and its rate granularity. A dataset with hourly data only (D1) projects from the rate of the last full hour. Grill Q17, Q18 (defaults). |
| DO duration unit | Phase 4 checks the unit of `durableObjectsPeriodicGroups.sum.duration` against the GraphQL docs, converts to GB-s, and records the conversion in a test fixture. Grill Q20 (default). |
| Overrides | The existing `--limit <metric>=<n>` override replaces the limit of the account's current plan: the daily limit on a free account, the period included amount on a paid account. Overrides stay in the CLI. Grill Q15. |
| Period samples | A new usage migration adds `kind TEXT NOT NULL DEFAULT 'day' CHECK (kind IN ('day','period'))` to `usage_samples`. A period row stores the period start in `day`. Every account keeps its day samples and day charts; a paid account also gets period samples. The overview queries add `kind = 'day'` where they read days. Grill Q7, Q8 (default). |
| Overview columns | The 6 metric columns stay (Hyperdrive, Workers, KV reads, writes, deletes, lists). One new "Other" column shows the highest percent among the other metrics, with the metric name. "Resets in" is per account: 00:00 UTC for a free account, the period end for a paid one. Grill Q14, Q19 (default). |
| Plan pill | The plan shows as a neutral pill with the text "Paid" or "Free" in the overview Plan column and in the account page header meta line. A manual plan shows only in the Settings tab, not on the pill. Owner request 2026-12-05; grill Q4, Q5. New DESIGN.md component. |
| Settings tab | The account page gets a fourth tab, Settings, with the plan control (Auto, Free, Paid), the detected plan ("Cloudflare: Paid") and the detection error, if any. The page header stays read-only. Grill Q6, Q15. |
| Write route | `POST /api/account-plan` with `{"accountId": "...", "plan": "auto"\|"free"\|"paid"}`, with the checks of `POST /api/run`: a session, the same origin, a JSON body, and valid fields. It writes only `core_accounts`, never Cloudflare. Grill Q9 (default). |
| UI house rules | From DESIGN.md: the state is never shown by color alone; badges use `-text` on `-bg`; sentence case for buttons, labels and tab names; buttons are 36px (44px on touch); each tab has an icon and a name; tabs are links with `?tab=`; no chart on the overview; a list of items is a table. The pill is neutral (it shows a fact, not a state), so it does not use the state colors. |
| Approved mockup | The owner approved the Phase 1 mockups on 2026-12-05: `/home/dev/mockups/flarealoy/0008-paid-usage/overview-light.png`, `overview-dark.png`, `settings-light.png` and `settings-dark.png` (outside the repo). Three fixes apply to the build: the Other column shows only the metrics in scope (no R2), the pill has one style on the overview and the account page, and the selected plan option uses the accent color of the active tab with a checkmark, not the green state color. |
| Tests | Vitest, as today: unit tests in `test/usage/` and `test/core/` with recorded subscription and GraphQL responses (IDs replaced with example values), render snapshot tests for the pill, the Other column and the Settings tab, and route tests for `POST /api/account-plan` beside the existing `/api/run` tests. |
| Issues | One GitHub issue for the whole plan, filed with issuekit. Grill Q22. |
| Deploy | Claude deploys with Dokploy over SSH after the QA plan passes, and copies the database file first. Grill Q23. |

## Approach

Recommended: detect the plan in the `usage.check` job on every run, store it on the account, and give each metric row a free limit and a paid limit with its own period. This reuses:

- `core_accounts.plan` and `checkPlan` (`src/core/accounts.ts`) as the effective plan, with new columns for the source, the detected plan and the period.
- `requireRead` (`src/core/tokens.ts`) and the usage API adapter (`src/modules/usage/node/api.ts`) for the subscriptions call.
- The metric table in `src/modules/usage/core/limits.ts`: each row gets a `paid` entry, so `limitsFor` stays the only place that knows the plan.
- The generic GraphQL builder in `src/modules/usage/core/query.ts`: a third alias per metric reads the period total, and the builder groups rows by product.
- `evaluate` and `usageAlert` (`src/modules/usage/core/evaluate.ts`) with a period end in place of the fixed 00:00 UTC reset.
- The `POST /api/run` guards in `src/node/web.ts` for the new write route, and `accountRow`, `renderAccountPage` and the tab bar in `src/web/render.js` for the pill and the Settings tab.

Rejected:

- Only detect the plan and keep "paid means no checks": removes the false alerts but leaves paid accounts with no cost warning.
- The calendar month for the paid period: the alerts would reset on the wrong day (the period of the paid account starts on the 23rd). Kept only as the fallback.
- Read the plan once a day: a plan change takes up to a day to show.

### Phase 1: Pill and Settings tab mockup (built 2026-12-05)
Attended: the owner approves the look of the "Paid"/"Free" pill, the overview "Other" column, and the Settings tab with the plan control, in light and dark themes.
Make the mockups with Codex image generation, outside the repo, one image per variation. Record the approved image path and the date as a Design decisions row.
Done when: the owner has approved one mockup, and this plan has a Design decisions row with its path and the date.

### Phase 2: Plan detection and storage (built 2026-12-05)
- Add a core migration: `core_accounts.plan_source` (`auto` or `manual`, default `auto`), `detected_plan`, `period_start` and `period_end` (ISO text or null), `plan_checked_at`, and `plan_error` (text or null). Update `ACCOUNTS_TABLE`, `ACCOUNT_SQL`, the export and the import.
- Add `src/core/plan-detect.ts` (core, no Node API): the parser of a subscriptions response into `{ plan, periodStart, periodEnd }`, with the paid states of the Design decisions.
- Add the subscriptions read to the usage API port and its Node adapter.
- In `runUsageJob`, read the plan of every account before its usage, write the result, and send the plan change and plan error alerts.
- CLI: `account set --plan auto|free|paid` (free or paid sets the source to manual), `account add` defaults to `--plan auto`, and `account list` prints the source, the detected plan, the period end and the detection error.
Done when: the repo's done-gate passes; tests with recorded responses show that a `workers_paid` subscription in each paid state turns an `auto` free account into paid with the period dates, that `Cancelled` makes it free, that a `manual` account keeps its plan but gets `detected_plan`, and that a 403 keeps the stored plan, sets `plan_error` and sends one error alert; `pnpm test test/core/purity.test.ts` passes.

### Phase 3: Paid limits and period evaluation (built 2026-12-05)
- Give each `MetricRow` a `paid` entry: the included amount for one period and the price per million, or none (Hyperdrive). Add the `workers.cpu` row.
- `limitsFor` returns the period limits for a paid account and the daily limits for a free account; each limit carries its period start and end.
- `usageQuery` reads the period total for paid limits; the minute rows still give the rate for the projection.
- `evaluate` projects to the period end and computes the estimated overage cost; the alert text speaks of the included amount and the cost. Dedupe keys use the period start in place of the day.
- Add the usage migration for `usage_samples.kind`, write period samples for paid accounts, and add `kind = 'day'` to the overview queries.
- `usage check` prints paid accounts with their period totals, the included amount, the estimated cost and the period end in the reset column.
Done when: the repo's done-gate passes; tests cover a paid account under 70%, at 70%, 90% and 100% of an included amount (100% is `critical`), a projection over the included amount with its cost, Hyperdrive with no limit, a paid override, the period boundary and a period longer than 32 days.

### Phase 4: D1, Durable Objects and Queues metrics (built 2026-12-05)
- Add the rows `d1.rows_read`, `d1.rows_written`, `d1.storage`, `do.requests`, `do.duration`, `do.rows_read`, `do.rows_written`, `do.storage` and `queues.operations` with their free and paid limits, source pages and checked dates.
- Extend `MetricRow` with the filter time field, the rate granularity and a `gauge` kind for the storage rows (the newest `max` value, no projection).
- Split the GraphQL read into one request for each product, and keep one usage error alert for each account when any request fails.
- Check the DO duration unit and record the conversion to GB-s in a fixture.
Done when: the repo's done-gate passes; tests with recorded responses cover each new metric on both plans, a storage gauge at 70%, 90% and 100% of 5 GB, the D1 hourly projection and one failed product request; and `flarealoy usage check` on the server prints the new metrics for all three accounts with the correct plan limits.

### Phase 5: Web display (built 2026-12-05)
- The overview Plan column and the account page header show the plan pill.
- The overview gets the "Other" column and a "Resets in" value for each account.
- The meters of a paid account use the included amount; Hyperdrive shows the total with "no limit". The Usage tab has charts for the new metrics; a paid account keeps its day charts and gets the period total with the estimated overage cost when it is above $0.
- Update the overview zod schema and the render snapshots.
Done when: the repo's done-gate passes, with render snapshots for a free account, a detected paid account, a manual paid account, an account with a detection error, and an Other column at 0%, 75% and 100%.

### Phase 6: Settings tab and plan route (built 2026-12-05)
- Add `POST /api/account-plan`: session, same-origin and JSON checks, 404 for an unknown account, 400 for a bad plan, one log line for each change.
- Add the Settings tab (`?tab=settings`) from the approved mockup: the plan control, "Cloudflare: Paid" (or Free, or "not detected" with the error), and the source. `src/web/app.js` sends the request and reloads the page. Without scripts, the tab shows the values read-only.
- After a change to Auto, the tab says "Detects on the next check" until `usage.check` runs.
Done when: the repo's done-gate passes, with route tests for no session (401), another origin (403), a bad body (400), an unknown account (404) and a valid change (200, row updated), and a render snapshot of the Settings tab for each source.

### Phase 7: Docs, QA and deploy
- README: the token permission "Billing: Read", the plan source and the detected plan, the paid and new metrics tables with the period, the new CLI forms, the Settings tab, and the rollback SQL. DESIGN.md: the plan pill, the Other column and the Settings tab.
- Write the QA plan with qakit and run it.
- Copy `/data/flarealoy.sqlite` on the server, then deploy with Dokploy over SSH.
Done when: the repo's done-gate passes, `pnpm check:private` passes, `flarealoy account list` on the server shows the paid account as `paid auto` with period end 2026-12-23 and the other two as `free auto`, the live overview shows the "Paid" pill and period meters for the paid account, and no Free plan alert goes out for the paid account during the 24 hours after the deploy.

## Migration and rollback

Phase 2 adds columns to `core_accounts` in a new core migration. Existing rows get `plan_source = 'auto'`, so the first `usage.check` run after the deploy sets their plan from the subscriptions; the paid account stays paid and the other two stay free, which matches their stored values. The export and import add the new columns; an import of an old export without them fills the defaults. Phase 3 adds `usage_samples.kind` in a new usage migration, with `'day'` for every existing row.

Rollback: the previous image cannot open a database with a newer schema version. The README gives one SQL step that drops the new columns, deletes the period samples, and sets the core and usage schema versions back, as `USAGE_ROLLBACK_SQL` does today. Phase 7 copies the database file before the deploy, so a failed deploy can also restore the copy.

## Open questions

None. Every grill decision is settled.

## Non-goals

- Billing data: invoices, the real charged amount, or the $5 base price. Flarealoy gives an estimate from the public prices only.
- R2, Images, Zero Trust, Workers AI and zone plans (Pro, Business).
- A usage breakdown for each Worker script, database or Durable Object class.
- Limit overrides in the web page; they stay in the CLI.
- Writes to Cloudflare: the Settings tab changes only the flarealoy database, never the subscription.
- A global settings page.
