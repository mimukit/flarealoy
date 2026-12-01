# QA Plan: Web monitor redesign

_Generated 2026-12-01 · updated 2026-12-01 · against `738b09f` (clean) · covers issue #29, plan 0007 phases 2 to 5: the overview with the Accounts table, the account page with the Usage, Zones and Alerts tabs, the service page, the 404 page and the shared header_

## Summary
- The web monitor shows an overview of all accounts, one page for each account, and one service page.
- Working means each page shows the fixture data correctly in both themes at 1440 px and 390 px, and matches the round 2 mockups and `DESIGN.md`.

## Environment
True for the whole plan. Do this once, before Scenario 1.

- Branch / build under test: `issue-29-plan-the-web-monitor-redesign` at `738b09f`, built with `pnpm build`.
- Base URL: `http://127.0.0.1:8767`. The PIN is `271828`.
- Database: a fixture file outside the repo with 3 accounts (`example-shop`, `example-labs`, `example-studio`, all on the Free plan), 15 zones (2 drift, 1 legacy, 1 error, 11 in sync), usage samples for today and the last 10 to 40 days (Workers requests of `example-shop` near 74%), 3 job runs (`security.diff` failed) and 6 alerts. The seed script is `seed-fixture.mjs` in the run scratch folder. It is not in the repo.
- Jobs: `core.heartbeat` runs every 1 day so that the Run now button exists. The other two jobs are off. No job calls Cloudflare.
- Mockups: `/home/dev/mockups/flarealoy-web-redesign/round-2/` on the dev box. Where an image differs from `DESIGN.md` or plan 0007, the files win.
- Screenshots: local to this run at `738b09f` and not committed. The names under each case match the labels in the gallery.

Launch with:

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN FLAREALOY_DB="$FIXTURE_DB" FLAREALOY_WEB_PIN=271828 FLAREALOY_WEB_PORT=8767 FLAREALOY_HEARTBEAT_INTERVAL=24h FLAREALOY_SECURITY_DIFF_INTERVAL=off FLAREALOY_USAGE_CHECK_INTERVAL=off node dist/cli/main.js run
```

- [ ] Environment ready

## Test cases at a glance

Priority legend: 🔴 Critical · 🟡 Normal · 🟢 Low

| # | Scenario | Test case | Priority |
|------|----------|-----------|----------|
| TC-1.1 | 1: Fixture database, no session | The PIN screen looks right | 🟢 Low |
| TC-1.2 | 1: Fixture database, no session | The overview matches the mockup on a wide screen | 🔴 Critical |
| TC-1.3 | 1: Fixture database, no session | The overview reads well on a phone | 🔴 Critical |
| TC-1.4 | 1: Fixture database, no session | The Usage tab matches the mockup | 🟡 Normal |
| TC-1.5 | 1: Fixture database, no session | The Zones and Alerts tabs match the mockup | 🟡 Normal |
| TC-1.6 | 1: Fixture database, no session | The service page matches the mockup | 🟡 Normal |
| TC-1.7 | 1: Fixture database, no session | The 404 page looks right | 🟢 Low |

## Scenario 1: Fixture database, no session

**Setup.** Run once, for every case in this scenario.

1. Seed the fixture database outside the repo. Set `FIXTURE_DB` to its path.

```sh
node seed-fixture.mjs "$PWD" "$FIXTURE_DB"
```

2. Start the server with the launch command in **Environment**.

- [ ] Setup complete

### TC-1.1: The PIN screen looks right  ·  🟢 Low

**Goal.** The PIN screen follows `DESIGN.md` in both themes and on both screen sizes.

**Steps**

1. Open `http://127.0.0.1:8767/` in a private window at 1440 x 900 px, then at 390 x 844 px. Switch the device theme between dark and light.
   - [ ] The PIN card is centered, legible and uses the design colors in each variant
     - screenshots: `pin-dark-1440` · `pin-light-1440` · `pin-dark-390` · `pin-light-390`
2. Type the PIN `271828` and press Enter.
   - [ ] The overview opens

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

### TC-1.2: The overview matches the mockup on a wide screen  ·  🔴 Critical

**Goal.** The owner sees the state of all accounts in one screen, in the layout of mockups `r2-01-overview-dark.png` and `r2-02-overview-light.png`.

**Steps**

1. Open the overview at 1440 x 900 px in the dark theme. Compare it with `r2-01-overview-dark.png`. Click the theme toggle and compare it with `r2-02-overview-light.png`.
   - [ ] The layout, the meters, the badges and the dots match the mockups and `DESIGN.md`
     - header: brand, data time, red Service dot, theme toggle, Log out
     - Accounts panel: filter box, column icons and names, meter colors (73% yellow, others green)
     - Security cell: "5 zones" with `1 drift` and `1 error` for `example-shop`, `1 drift` and `1 legacy` for `example-labs`, "all in sync" for `example-studio`
     - screenshots: `overview-dark-1440` · `overview-light-1440`
   - [ ] The column headers read well where "KV reads", "KV writes", "KV deletes" and "KV lists" wrap to two lines
     - the whole table fits the panel, and "Data until" is fully visible
     - screenshots: `overview-dark-1440` · `overview-light-1440`

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

### TC-1.3: The overview reads well on a phone  ·  🔴 Critical

**Goal.** On a phone the Accounts table scrolls inside its panel and the page stays in the screen width.

**Steps**

1. Open the overview on a phone or at 390 x 844 px with device emulation. Swipe the Accounts table sideways.
   - [ ] The header and the Accounts panel read well, and the Account column stays in place
     - screenshots: `overview-dark-390` · `overview-light-390`
   - [ ] On a real phone, the page itself does not scroll sideways and is not zoomed out
     - The agent measured 390 px for the page width in device emulation. See **Browser checks**.

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

### TC-1.4: The Usage tab matches the mockup  ·  🟡 Normal

**Goal.** The Usage tab of an account looks like `r2-03-account-usage-dark.png` on each range.

**Steps**

1. Click `example-shop` on the overview. Look at the Usage tab on the range Today, then choose 30 days in the range picker.
   - [ ] The header panel, the tab bar and the chart panels match the mockup and `DESIGN.md`
     - chart: line color, grid, axis labels, the dashed limit line with "Limit 100k"
     - panels without samples show the "No data yet" line
     - screenshots: `account-usage-today-dark-1440` · `account-usage-today-light-1440` · `account-usage-30d-dark-1440` · `account-usage-30d-light-1440`
   - [ ] The charts and the panels read well on a phone
     - screenshots: `account-usage-today-dark-390` · `account-usage-today-light-390` · `account-usage-30d-dark-390` · `account-usage-30d-light-390`

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

### TC-1.5: The Zones and Alerts tabs match the mockup  ·  🟡 Normal

**Goal.** The Zones tab looks like `r2-04-account-zones-dark.png`, and the Alerts tab uses the same table style.

**Steps**

1. Click the Zones tab of `example-shop`.
   - [ ] The zones table matches the mockup: state dots and badges, the error text under `pay.example.com`, the dashboard links
     - screenshots: `account-zones-dark-1440` · `account-zones-light-1440` · `account-zones-dark-390` · `account-zones-light-390`
2. Click the Alerts tab.
   - [ ] The alert rows read well, with the severity dot, badge and title
     - screenshots: `account-alerts-dark-1440` · `account-alerts-light-1440` · `account-alerts-dark-390` · `account-alerts-light-390`

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

### TC-1.6: The service page matches the mockup  ·  🟡 Normal

**Goal.** The service page looks like `r2-05-service-dark.png`, with the Run column header that `DESIGN.md` asks for.

**Steps**

1. Click the Service item in the header.
   - [ ] The header panel, the Jobs table and the Recent alerts table match the mockup and `DESIGN.md`
     - Jobs: Schedule "daily" for `core.heartbeat`, red `Failed` badge and the error text for `security.diff`, the Run column with a play icon
     - screenshots: `service-dark-1440` · `service-light-1440` · `service-dark-390` · `service-light-390`
2. Click Run now on `core.heartbeat`.
   - [ ] The status text and the new Last run time are easy to notice
     - screenshots: `service-after-run-light-1440`

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _The Recent alerts order follows the insertion order of the fixture (`ORDER BY id DESC`), so its times are not in time order here. In production the alerts are written in time order._

### TC-1.7: The 404 page looks right  ·  🟢 Low

**Goal.** An unknown account ID gives a clear page in the shared shell.

**Steps**

1. Open `http://127.0.0.1:8767/account/0000000000000000000000000000ffff`.
   - [ ] The page says that the account does not exist and gives a way back to the overview
     - screenshots: `notfound-dark-1440` · `notfound-light-1440` · `notfound-dark-390` · `notfound-light-390`

**Result**

- [ ] Pass
- [ ] Fail
- [ ] Skipped

**Notes.** _what actually happened on a fail; why it was skipped_

**Reset.** Stop the server with Ctrl+C. Delete the fixture database file.

```sh
rm "$FIXTURE_DB"
```

## Automated verification (by AI agent)
_Checks the agent ran itself. No action needed from the tester; listed here for context and sign-off._

Commands run (one per block; chain with `&&` when they must run together):

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm typecheck
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm test
```

```sh
env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN pnpm build
```

```sh
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8767/service
```

```sh
curl -s -c cookies.txt -o /dev/null -w '%{http_code}' --data-urlencode pin=271828 http://127.0.0.1:8767/login
```

```sh
curl -s -b cookies.txt -o /dev/null -w '%{http_code}' http://127.0.0.1:8767/account/0000000000000000000000000000aaa1
```

```sh
curl -s -b cookies.txt -o /dev/null -w '%{http_code}' http://127.0.0.1:8767/service
```

```sh
curl -s -b cookies.txt -o /dev/null -w '%{http_code}' http://127.0.0.1:8767/account/0000000000000000000000000000ffff
```

```sh
curl -s -b cookies.txt -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8767/service
```

```sh
curl -s -b cookies.txt -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8767/account/0000000000000000000000000000aaa1
```

```sh
grep -cE '\.(cards|history-grid|metric)\b' src/web/style.css
```

- ✅ C1 · `pnpm typecheck` → exit 0, `pnpm test` → exit 0 (41 files, 612 tests), `pnpm build` → exit 0, each run again on `738b09f` (clean) under `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN`. No earlier gate result names `738b09f`, so the agent did not reuse one
- ✅ C2 · `GET /`, `/service`, `/account/<aaa1>` without a session → 200 with the PIN screen (`id="pin"` present)
- ✅ C2 · `POST /login` with the PIN → 303; with the session `/account/<aaa1>` → 200, `/service` → 200, `/account/<ffff>` → 404
- ✅ C2 · `POST /service` → 405, `POST /account/<aaa1>` → 405; `test/core/web.test.ts` passes in the gate run above
- ✅ C3 · `GET /` with a session → 3 account rows; `example-shop` Security cell → "5 zones 1 drift 1 error"; `zones-table` on the overview → 0 matches; the overview snapshot test passes in the gate run above
- ✅ C4 · `.cards`, `.history-grid`, `.metric` rules in `src/web/style.css` → 0
- ✅ C5 · snapshots exist for the Usage, Zones and Alerts tabs and for range 30d (`test/core/__snapshots__/page.test.ts.snap`); the test "shows one line with the cause on the Usage tab of an account with no samples" passes in the gate run above
- ✅ C6 · the page test "shows the alerts whose title starts with the account label or one of its zone names, newest first" passes in the gate run above
- ✅ C7 · `scheduleText('15m')` → "every 15 min" in the page test; the service snapshot passes in the gate run above
- ✅ C11 · `README.md` lines 59 to 65 describe the overview, `/account/<account ID>` and `/service`; `docs/qa/0011-qa-web-monitor-2026-12-01.md` names the three page types and the 390 px width (the fix commit did not change either file)

### Browser checks
_Driven with chrome-headless-shell 1255 over CDP (a script in the run scratch folder) against `http://127.0.0.1:8767` at `738b09f`, on a fixture seeded again for this run. 33 screenshots, local to this run and not committed. 75 checks passed, 0 failed. The first run at `e864b1a` had 4 failures (the overview was 1002 px wide at 390 px, and the Accounts table cut "Data until" at 1440 px); the fix commit `738b09f` changed `src/web/style.css` and `src/web/render.js`, so every browser check below ran again._

- ✅ PIN screen · `id="pin"` present, page width equal to the viewport → 4 of 4 variants (dark and light, 1440 and 390)
- ✅ `/service` and `/account/<aaa1>` without a session → the PIN screen
- ✅ Wrong PIN → "Wrong PIN."; correct PIN → `/` with 3 account rows
- ✅ Every page type in both themes at 1440 x 900 → `data-theme` matches the stored theme, `innerWidth` 1440, `scrollWidth <= clientWidth` → 14 of 14 (overview, Usage Today, Usage 30d, Zones, Alerts, service, 404)
- ✅ Every page type in both themes at 390 x 844 → `scrollWidth` 390 = `clientWidth` 390 = `innerWidth` 390 → 14 of 14
- ✅ C8 · overview, dark, 1440 x 900 → `scrollHeight` 900 = `innerHeight` 900; 3 of 3 rows, 3 of 3 Security cells and the service status item in the viewport
- ✅ C8 · overview, light, 1440 x 900 → the same: `scrollHeight` 900, 3 rows, 3 Security cells, status item in view
- ✅ Accounts table at 1440 x 900, dark and light → table `scrollWidth` 1246 = wrapper `scrollWidth` 1246 = wrapper `clientWidth` 1246; the "Data until" header ends at 1343 px = the wrapper edge at 1343 px; its 3 cells ("19:15 UTC") are inside the wrapper
- ✅ C9 · overview, dark, 390 x 844 → the table wrapper scrolls (`scrollWidth` 1170 > `clientWidth` 356, `scrollLeft` 300); the Account cell stays at 17 px (`position: sticky`) while column 2 moves from 171 px to −129 px; the page `scrollWidth` 390 = `clientWidth` 390 = `innerWidth` 390
- ✅ C9 · overview, light, 390 x 844 → the same values
- ✅ Charts · Usage tab, Today and 30d, both themes, both sizes → 2 canvas elements each, 582 x 160 px at 1440 and 324 x 160 px at 390
- ✅ Filter box · "labs" → 1 row (`example-labs`); "zzz-none" → 0 rows and "No account matches the filter."
- ✅ Sort · Account header click → `example-labs, example-shop, example-studio` (`aria-sort` ascending); second click → reversed (descending)
- ✅ Theme toggle · light → dark (`localStorage` `dark`, body background `rgb(13, 15, 19)`) → light
- ✅ Range picker · summary click opens the list → Today, 7 days, 30 days, 90 days; the 30 days link → `?tab=usage&range=30d`, charts change from `today` to `daily:30`
- ✅ Tab bar · Usage (current), Zones, Alerts, each link keeps `range=30d`
- ✅ C6 · Zones tab of `example-shop` → 5 zones (cdn.example.com, example.com, example.net, pay.example.com with "zone not found", shop.example.com); Alerts tab → "example-shop: Workers requests at 74% of the limit", "pay.example.com: check failed", "shop.example.com: drift found" (no alert of another account)
- ✅ Run now · with the POST held → button disabled, text "Running…", status "Running core.heartbeat…"; after the POST → Last run 19:13 UTC → 19:24 UTC, button "Run now" enabled, status "core.heartbeat ran."
- ✅ C7 · jobs table → "Job Schedule State Last run Error Run", `core.heartbeat daily OK`, `security.diff — Failed … Request timed out`; header Service dot → `dot tone-over`, `rgb(220, 59, 59)`, title "Service: 1 job failed"
- ✅ C2 · `/account/<ffff>` → HTTP 404 in each of the 4 variants
- ✅ CSP · 0 Content Security Policy entries over the whole run
- ✅ Console · 0 exceptions and 0 console errors; the 9 log entries are the expected network 404 of the 404 page (8) and the 401 of the wrong PIN (1)

## Not covered / needs human judgment
- C10: the match with the round 2 mockups and `DESIGN.md` is a human judgment in TC-1.1 to TC-1.7.
- A real phone: the agent used Chromium device emulation at 390 x 844, not a phone.
- The 60-second poll and the PIN lockout: plan 0006 and QA plan 0011 cover them, and the redesign did not change them.
- Run now on `security.diff` and `usage.check`: these jobs read Cloudflare, so the agent kept them off.
- Security: the PIN, the session cookie and the CSP rules did not change in this issue; the agent checked only the CSP log.

## Overall result
_Tick one when you finish the run, or skip the ticks. Report each failure in the agent session or as a PR comment, and the agent records it here._

- [ ] Pass: every case passed
- [ ] Fail: at least one case failed
- [ ] Partial: cases were skipped or not reached
