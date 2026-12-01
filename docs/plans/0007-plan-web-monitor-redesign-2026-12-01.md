# Plan: the web monitor redesign
Grilled: 2026-12-01

## Context

The web monitor of plan 0006 shows everything on one long page: 18 usage cards with a chart each, 18 charts of daily highest totals, the zone list, the service panel and the alerts. On a wide screen the page is about 2,000 pixels high with 3 accounts and 15 zones, and it grows with each account. The owner cannot see the state of all accounts at a glance, because the state of each account is spread over 6 cards.

The owner wants the layout of Beszel: one overview page with a compact table, and a detail page with tabs for each item. Reference screenshots of Beszel (the owner's own instance) were attached to the planning chat on 2026-12-01: the "All Systems" table, and a system page with a meta line, a time range picker and the tabs Core, Network, Disk, Services and Updates.

- Concept: replace the one long page with three page types: an overview with one accounts table, an account page with the tabs Usage, Zones and Alerts, and a service page.
- Problem: the owner must scroll and read 36 charts to find the one account or zone that needs attention.
- User: the owner only, from a device on the tailnet, as in plan 0006.
- Goal behind the request: the owner sees in one screen, without scrolling, which account is near a limit, which zone is in drift, and whether the service jobs work.
- Target: with the 3 accounts and 15 zones of today, the overview page shows every account row, the state of every account's zones and the service state in one window of 1440 by 900 pixels (proposed; baseline: about 2,000 pixels of page height in the owner's screenshot of 2026-12-01). The browser check of the last phase measures it.

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Pages | Three page types, each a server route that renders the first HTML: `GET /` (overview), `GET /account/<accountId>` (account page) and `GET /service` (service page). An unknown account ID gives a 404 page in the same shell. The URL uses the account ID, because `core_accounts.label` is not unique and `account_id` is (grill Q2 default). Owner picks, 2026-12-01. |
| Overview rows | One Accounts table on the overview, one row per account. The owner first picked two tables (Accounts and Zones), then removed the Zones table on 2026-12-01 after the round 1 mockups: each zone has only 3 facts (check state, change count, check time), so 15 zone rows add nothing to scan. The zones of an account stay on its Zones tab. Zone traffic data, which would give a Zones table real numbers, is issue #30 and needs its own plan. Owner pick, 2026-12-01. |
| Accounts table columns | Account (state dot and label, links to the account page), Plan, one column per metric of `METRICS` (percent and a small bar in the state color, or `no limit`), Security (the zone count and a badge for each state that needs action, for example "13 zones · 2 drift · 1 error": a yellow badge for drift and legacy, a red badge for error; "all in sync" in muted text when no zone needs action), Resets in, Data until. The state dot of the row shows the worst state of the usage metrics and the zones, and the Security cell or the metric cell says why. A metric with no limit shows `no limit` in muted text. |
| Account page | A header panel with the account label, a state dot with its text, the plan, the zone count, "resets in" and "data until", and a range picker. Tabs: Usage, Zones, Alerts. Owner pick, 2026-12-01. |
| Usage tab | A grid of chart panels, two columns on a wide screen, one per metric. Each panel has the metric name as title, "used / limit (percent)" as subtitle, a state badge, and one uPlot chart with the limit line. |
| Range picker | Today, 7 days, 30 days, 90 days. Today draws today's total over the hours of the day with the last 7 days in a lighter color, as plan 0006 does. 7, 30 and 90 days draw the highest total of each day from the 90-day series. Default: Today. |
| Zones tab | A table of the zones of this account: Zone (state dot, name, and an external link icon to the Cloudflare dashboard in a new tab), State (badge), Changes, Last check. An error zone shows its error text under the name. |
| Alerts tab | The sent alerts of this account, newest first, as a table: Time, Severity, Title. An alert belongs to the account when its title starts with `<account label>: ` (usage alerts, `src/modules/usage/core/evaluate.ts`) or with `<zone name>: ` for a zone of the account (security alerts, `src/modules/security/core/drift-job.ts`). No schema change. The page reads the alerts of the overview document, so the tab shows the matches among the last 20 alerts. Grill Q1 default, 2026-12-01. |
| Service page | Opened from a status item in the header: a dot (green when the last run of every job is ok, red when one failed) and the text "Service". The page has a jobs table (Job, Schedule, State, Last run, Error, Run now) and the table of the last 20 sent alerts. The Schedule column shows "every 15 min" or "daily" from each job's `intervalMs`: the service section gets an `interval` text per job (the existing interval formatter of `src/core/scheduler.ts`), a change to the overview JSON only. Owner pick, 2026-12-01; Schedule is grill Q5 default. |
| Navigation | Plain links with full page loads, no client router. Tabs and the range picker are links with query parameters: `?tab=usage|zones|alerts` and `?range=today|7d|30d|90d`. The server renders the first HTML of each route, so the page works before the first poll and the CSP stays `default-src 'self'`. A full load is cheap: the page has 3 small files and uPlot. |
| Filter and sort | The overview has one filter box that filters the Accounts table by text. Each sortable column header sorts its table on click, as in Beszel. Filter and sort run in `app.js` on the rendered rows, with no new data request. |
| Data | `GET /api/overview` stays the one data document, and each page polls it every 60 seconds as today. The document already holds the 7-day and 90-day series of each account, which cover every range. The overview schema changes only if the Alerts tab needs an account per alert (Open questions). |
| Header | One header on every page: the brand (links to `/`), "Updated HH:MM UTC", the service status item, the theme toggle and Log out. |
| Old page | The usage cards, the history grid and the two-column layout of plan 0006 go away. Their render code and CSS are deleted in the phase that replaces them, so no dead code stays. |
| UI house rules | `DESIGN.md` at the repo root holds the rules and the tokens, written on 2026-12-01 from `src/web/style.css`. Every screen of this plan follows it. Rules carried from plan 0006: state colors green, yellow, red and grey with a text label always; every time in UTC with the suffix `UTC`; external links in a new tab; dark and light themes with a toggle. New rules for this plan (recorded in `DESIGN.md`): tables for lists, panels for groups, tabs for the parts of one item, one page width of 1280 pixels, no card per metric on an overview. |
| Visual reference | Round 2 mockups, in `/home/dev/mockups/flarealoy-web-redesign/round-2/` on the dev box, outside the repo: `r2-01-overview-dark.png`, `r2-02-overview-light.png`, `r2-03-account-usage-dark.png`, `r2-04-account-zones-dark.png` and `r2-05-service-dark.png`. The owner approved them on 2026-12-01. Where an image differs from `DESIGN.md` or this plan, the file wins: the past-day chart lines span the whole day, "all in sync" is muted text with no badge and no plus signs, the header aligns with the panels in both themes, and the dots, badges and Run now buttons take their token sizes. The Beszel screenshots of 2026-12-01 are the style reference, not a look to copy. |
| Tests | Vitest, as today. Each page renderer gets a snapshot test from a fixture overview (`test/core/page.test.ts` is the model). The server tests (`test/core/web.test.ts`) get the new routes: 200 with a session, the PIN screen without one, 404 for an unknown account, and 405 for other methods. |
| Phone layout | Under 760px the Accounts table scrolls sideways inside its panel, and the Account column stays in place with `position: sticky`. The page never scrolls sideways. Grill Q4 default, 2026-12-01. |
| Browser check | As in plan 0006: the headless Chromium on the dev box (with `verifykit`) against a local `flarealoy run` on a fixture database, screenshots outside the repo, narrow and wide windows, both themes. |
| Test environment | Every test, build and Docker command runs under `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN`, as in plans 0005 and 0006. |
| Issues and branch | Phases 2 to 5 are one issue, #29, built by one unattended afkkit run on the existing branch `issue-29-plan-the-web-monitor-redesign`, so one PR holds `DESIGN.md`, this plan and the build, with one commit per phase. Owner picks, grill Q6 and Q7, 2026-12-01. |
| Outward actions | The build files no follow-up issue. A follow-up goes in the PR body as a line for the owner. Grill build-stop default, 2026-12-01. |

## Approach

Recommended: the "ideal" shape, three server-rendered page types with link navigation, on the stack plan 0006 built. It reuses:

- `src/web/render.js` and its shared helpers (`escapeHtml`, `formatNumber`, `formatTime`, `formatDuration`): one render function per page type replaces `renderMain`, and the server and the browser still share them.
- `src/node/page.ts` (`renderPage`, `pageRenderer`) and `src/node/web.ts` (the route table, the session check, the security headers) for the new routes.
- `src/core/overview.ts` and the two module overview builders, unchanged unless the Alerts tab needs an account per alert.
- `src/web/app.js` for the poll, the theme toggle, the Run now button and the uPlot options (`todayOptions`, `dailyOptions`).
- The `:root` tokens of `src/web/style.css`, now recorded in `DESIGN.md`.

Rejected alternatives:

- Minimal: keep one page and fold the usage cards into an accounts table, with the charts behind a click that opens a panel. Smaller diff, but the page still mixes all three subjects, and a client-side panel cannot be linked or reloaded.
- Client router: one HTML shell with a hash router in `app.js`. It avoids server routes, but the server can no longer render the first HTML, so every page is empty until the first poll.
- Lateral: send the data to a general dashboard tool (Grafana on the SQLite file, or Beszel itself). Beszel has no input for outside data, and Grafana adds a second service and a second auth system for one owner.

### Phase 1: pick the look (built 2026-12-01)

Attended: the owner picks one mockup set and approves it.

- Make mockup images with Codex image generation (the owner's `codex-images` and `uikit` rules), following `DESIGN.md`: the overview, the account page on the Usage tab, the account page on the Zones tab, and the service page, in dark. Add the overview in light. Use example labels such as `example-shop` and `example.com`, never a real account or zone.
- Make 2 variants of the overview: A with the metric columns as percent plus a bar, B with the metric columns as percent only and one "Highest" bar column.
- Round 1 (2026-12-01): the owner picked variant A, removed the Zones table from the overview, and asked for 6 fixes in round 2: the header inside the 1280px column, a clock icon on the range picker, a label on the limit line and realistic past-day lines in the charts, grey (not green) for Info alerts, a true meta line on the service page, and icons in every table header.
- Round 2 (2026-12-01): the owner approved the 5 images of round 2 as the visual reference.
- Keep the images outside the repo. Record the pick, its path and the date in the "Visual reference" row of this plan. Update `DESIGN.md` if the pick changes a rule.

Done when: the "Visual reference" row names the picked images, their path outside the repo, and the date of the owner's pick.

### Phase 2: the page shell and the routes (#29)

- Split `renderMain` into a shared shell (the header with the service status item) and one render function per page type. Add the 404 page.
- Add `GET /account/<accountId>` and `GET /service` to the route table in `src/node/web.ts`, with the same session rule as `GET /`.
- Make `app.js` read the page type from the first HTML, poll, and render only the current page.
- Restyle the header, the panels, the tables, the tabs, the badges and the buttons from `DESIGN.md`.

Done when: the repo's done-gate passes; `test/core/web.test.ts` shows 200 for `/account/<a fixture account ID>` and `/service` with a session, the PIN screen without one, and 404 for an unknown account ID.

### Phase 3: the overview page (#29)

- Render the Accounts table with the columns of the Design decisions, the Security column included.
- Add the filter box and the column sort in `app.js`.
- Delete the usage cards, the history grid and their CSS.

Done when: the repo's done-gate passes; the overview snapshot shows one row per fixture account, and a fixture account with a drift zone and an error zone shows both badges in its Security cell; `src/web/style.css` has no `.cards`, `.history-grid` or `.metric` rules.

### Phase 4: the account page (#29)

- Render the header panel, the range picker and the tabs Usage, Zones and Alerts.
- Draw one chart per metric for the chosen range, reusing `todayOptions` and `dailyOptions`.

Done when: the repo's done-gate passes; snapshots exist for each tab and for the range `30d`; a fixture account with no samples shows the empty line of `DESIGN.md` on the Usage tab.

### Phase 5: the service page and the browser check (#29)

- Render the jobs table with Run now, and the alerts table. Make the header status item red when a last run failed.
- Run the browser check of the Design decisions on all page types, both themes, at 390 by 844 and 1440 by 900 pixels.
- Update the README section of the web page and the QA plan of the web monitor.

Done when: the repo's done-gate passes; the browser check has screenshots of every page type in both themes and both sizes; at 1440 by 900 pixels the fixture overview with 3 accounts and 15 zones shows every account row with its Security cell and the service status item with no vertical scroll (the target).

## Open questions

None. The grill on 2026-12-01 settled every open question: Q1 (alerts by title prefix), Q2 (account ID in the URL), Q3 (no zone page), Q4 (sticky first column on a phone) and Q5 (Schedule column) as defaults, Q6 and Q7 by the owner.

## Non-goals

- Write actions past Run now: apply, restore, approve, reject, account edits.
- A change to the data the jobs collect, or a new job.
- A zone detail page. `run_zones` keeps no change list (grill Q3 default, 2026-12-01).
- Zone traffic data (requests, cache ratio, threats, errors) and a Zones table on the overview. Issue #30 tracks it.
- New auth, public access or HTTPS, as in plan 0006.
- A copy of Beszel's look: the layout pattern is the reference, the tokens stay Flarealoy's own.
