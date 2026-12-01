# Plan: the web monitor page

## Context

Flarealoy shows its data only through the CLI over SSH. The owner wants one web page, in the style of Beszel, that shows the usage of every account, the security state of every zone and the health of the service at a glance. The usage module (plan 0005) keeps one usage sample for each account and metric every 15 minutes, for 90 days. This plan shows those samples and the security and service data on one page.

- Concept: `flarealoy run` also serves one read-only web page with a PIN screen.
- Problem: to see the state of the accounts and zones, the owner must open SSH and run several commands. A slow rise in usage over days is not visible in a table.
- User: the owner only, from a device on the owner's Tailscale network.
- Goal behind the request: the owner sees a limit coming and a zone in drift without a CLI command.
- Target: open, no baseline. The page is new, so no measured load time exists. See Open questions.

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Order | After plan 0005. The usage section needs `usage_samples`. Owner pick, 2026-12-01. |
| Access | Tailscale network only. `docker-compose.yml` publishes the web port on `127.0.0.1` of the host only. The owner runs `tailscale serve` on the host, which gives an HTTPS address on the tailnet with a certificate. No Dokploy domain and no public port. Owner pick, 2026-12-01. |
| PIN | `FLAREALOY_WEB_PIN` in Dokploy. When it is not set, the web server does not start, and `flarealoy run` logs one line that says so. A PIN shorter than 6 characters stops `flarealoy run` with exit code 2. The server compares the PIN in constant time. No user accounts and no other auth system. Owner pick, 2026-12-01 (PIN); 6 characters is the agent default. |
| Wrong PIN limit | After 5 wrong PINs in 15 minutes, the server refuses every PIN for 15 minutes and logs one line. The limit is global, not per IP address, because every request comes through `tailscale serve` from `127.0.0.1`. |
| Session | A correct PIN gives a random 32-byte session token in memory, in a cookie with `HttpOnly`, `Secure`, `SameSite=Strict` and `Path=/`. A restart of the service ends every session. Browsers accept a `Secure` cookie on `http://localhost`, so a local test works. |
| Read-only | The page has no write action. The server accepts `GET` for the page, the data and the assets, and `POST` for the PIN and the log out only. Every other method gets 405. `security apply --write` and `restore` stay CLI only, because the container also holds the write token. Owner pick, 2026-12-01. |
| Server | `node:http` in `src/node/web.ts`, started by `flarealoy run` next to the scheduler, on `FLAREALOY_WEB_PORT` (default `8080`) in the container. No web framework. The server stops with the scheduler on SIGTERM. |
| Routes | `GET /` (the page, or the PIN screen without a session), `POST /login`, `POST /logout`, `GET /api/overview` (JSON, 401 without a session), `GET /assets/<file>`. |
| Data | `GET /api/overview` gives one JSON document: the accounts with their usage today, the 7-day and 90-day series, the zones with their last security state, the last run of each job, and the last 20 sent alerts. The browser asks for it every 60 seconds. The data changes every 15 minutes, so faster polling gives nothing. |
| View model | Each module builds its own section from its store: `src/modules/usage/core/overview.ts` and `src/modules/security/core/overview.ts`. `src/core/overview.ts` builds the service section and joins them. All three are pure, so the purity check covers them. The SQL lives in each module's `store-sql.ts`. |
| Page | One HTML page, one CSS file and one browser JavaScript file in `src/web/`, copied to `dist/web/` by the build script. The server renders the first HTML from the view model, so the page shows data before the first poll. The browser script swaps in new data and draws the charts. No React, no bundler and no build step for the page. |
| Charts | uPlot (MIT, about 50 KB), a runtime dependency pinned to an exact version. The build copies its files from `node_modules` to `dist/web/`. The page loads nothing from a CDN, so it works with no internet access past the tailnet. |
| Usage charts | For each account and metric: today's total over the hours of the day, the same line for each of the last 7 days in a lighter color, and the limit as a horizontal line. A bar under each card shows today's percent. A 90-day chart shows the highest total of each day. |
| History start | The charts start on the deploy day of the usage module, because plan 0005 has no backfill (grill of plan 0005, 2026-12-01). A chart with less than 7 days shows only the days it has. |
| UI house rules | No `DESIGN.md` exists in the repo. New rules for this page: one column on a phone, a grid of account cards on a wide screen; the state colors are green (under 70% or in sync), yellow (70% to under 100%, drift or legacy) and red (100% or more, error); every color has a text label too, so the state is clear without color. These rules can move into a `DESIGN.md` later. |
| Visual reference | None yet. Phase 1 makes mockup images and the owner picks one. |
| Tests | Vitest, as today. The view model functions get unit tests on an in-memory database with fixture rows. The first HTML render gets a snapshot test, as the security `render` step does. The server gets tests with `node:http` on port 0: the PIN screen, a wrong PIN, the lockout, a correct PIN and its cookie, 401 on `/api/overview` without a session, and 405 on `PUT`. The browser script gets a check in a headless browser in Phase 5. |

## Approach

The server runs in the same process as the scheduler, so it reads the same SQLite file through the same handle. The data writes happen every 15 minutes, and the page reads only, so lock waits stay short, as plan 0004 says for `docker exec`.

It reuses:

- `src/node/scheduler.ts` (`runService`) to start and stop the web server with the scheduler, on the same database handle and the same stop signal.
- `src/node/sqlite-store.ts` (`openDatabase`, `resolveDbPath`) for the database.
- `src/node/accounts-store.ts`, `src/node/alert-log.ts` (`list`) and `src/core/job-runs-sql.ts` for the accounts, the sent alerts and the job runs.
- The `runs` and `run_zones` tables of the security module (`src/modules/security/core/store-sql.ts`) for the last state of each zone.
- `usage_samples` and `limitsFor` from plan 0005 for the usage cards.
- `scripts/copy-baseline.mjs` as the model for the build step that copies `src/web/` and the uPlot files to `dist/`.
- `test/security/render.test.ts` as the model for the snapshot test of the HTML.

Rejected: a separate web container. It needs a second process on the same SQLite file and a second Dokploy service, for no gain. Rejected: a React single page app with a bundler. It adds a build step and a dependency tree for one read-only page. Rejected: a public Dokploy domain with the PIN only. The page shows client account names and zone names, and the owner picked the tailnet.

### Phase 1: pick the look

Attended: the owner picks one mockup image.

- Make 2 or 3 mockup images of the page with Codex image generation (the owner's `codex-images` and `uikit` rules): a dark page in the style of Beszel, with the account cards, the zone list and the service panel, plus the PIN screen. Use example labels such as `example-shop` and `example.com`, never a real account or zone.
- Keep the images outside the repo. Record the pick and its date in a Design decisions row of this plan.

Done when: this plan has a "Visual reference" row with the picked image, its path outside the repo, and the date of the owner's pick.

### Phase 2: the web server and the PIN

- Add `src/node/web.ts`: the server, the routes, the PIN check, the wrong PIN limit, the sessions and the 405 rule.
- Start it from `runService` when `FLAREALOY_WEB_PIN` is set, and stop it on the stop signal. Add `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_PORT` to the top-level help.
- For now, `GET /` after the PIN shows a plain page with the text "flarealoy".

Done when: `pnpm test` passes with the server tests listed in the Tests row; `flarealoy run` with no `FLAREALOY_WEB_PIN` logs that the web page is off and runs the jobs as before; a PIN of 5 characters exits 2.

### Phase 3: the overview data

- Add the three view model functions and their SQL, and `GET /api/overview`.
- Keep the security section for zones even when the usage module has no accounts, and the usage section when no zone exists.

Done when: `pnpm test` passes with view model tests for an empty database, one account under 70%, one account over 100%, a paid account without overrides (not shown as at risk), zones in each security state, and a failed last job run; `GET /api/overview` with a session returns JSON that matches the zod schema of the overview; `pnpm test test/core/purity.test.ts` passes.

### Phase 4: the page

- Add `src/web/index.html`, `src/web/style.css` and `src/web/app.js` from the picked mockup.
- Render the first HTML on the server from the view model. The browser script asks for `/api/overview` every 60 seconds and draws the uPlot charts.
- Copy `src/web/` and the uPlot files to `dist/web/` in the build.

Done when: the snapshot test of the first HTML passes; `pnpm build` puts `index.html`, `style.css`, `app.js` and the uPlot files in `dist/web/`; `npm pack --dry-run` lists them.

### Phase 5: Docker, Tailscale and docs

- Publish the web port in `docker-compose.yml` on `127.0.0.1:${FLAREALOY_WEB_HOST_PORT:-8080}:8080` only, with `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_PORT` in the environment list.
- Add a README section: set the PIN in Dokploy, then run `tailscale serve --bg --https=443 http://127.0.0.1:8080` on the host, then open the `ts.net` address from a tailnet device.
- Check the page in a headless browser against a local `flarealoy run` with a fixture database: the PIN screen, a wrong PIN, a correct PIN, the cards and the charts, and a new poll after 60 seconds.

Done when: `unset CLOUDFLARE_API_TOKEN CLOUDFLARE_WRITE_TOKEN; docker compose config` shows the web port bound to `127.0.0.1` only; the headless browser check has screenshots of the PIN screen and the page with fixture data, in a narrow and a wide window; the README section exists.

## Open questions

- Target: what load time is good enough? A proposal: `GET /api/overview` answers in under 200 ms with 90 days of samples for 4 accounts and 6 metrics (about 207,000 rows). Phase 3 can measure it with a test database.
- Session length: is a session that lasts until the next restart acceptable, or does the owner want a fixed time, for example 30 days?
- Is Tailscale on the Dokploy host, and does `tailscale serve` on the host reach the port that Docker publishes on `127.0.0.1`? The owner checks this on the server.
- Light and dark theme, or dark only as Beszel? Phase 1 can show both.
- Does the page need a link from each zone row to the Cloudflare dashboard? A link opens Cloudflare in a new tab and shows no data on the page itself.

## Non-goals

- Write actions on the page: apply, restore, approve, reject, account edits.
- User accounts, roles, OAuth or any other auth system past the PIN.
- Access from the public internet.
- Alerts from the page. The ntfy channel and Uptime Kuma stay the alert path.
- A Prometheus `/metrics` endpoint. It stays on the later list of IDEA.md.
