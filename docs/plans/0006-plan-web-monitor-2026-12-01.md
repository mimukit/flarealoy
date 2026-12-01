# Plan: the web monitor page
Grilled: 2026-12-01

## Context

Flarealoy shows its data only through the CLI over SSH. The owner wants one web page, in the style of Beszel, that shows the usage of every account, the security state of every zone and the health of the service at a glance. The usage module (plan 0005, issue #24) keeps one usage sample for each account and metric every 15 minutes, for 90 days. This plan shows those samples and the security and service data on one page.

- Concept: `flarealoy run` also serves one read-only web page with a PIN screen.
- Problem: to see the state of the accounts and zones, the owner must open SSH and run several commands. A slow rise in usage over days is not visible in a table.
- User: the owner only, from a device on the owner's Tailscale network.
- Goal behind the request: the owner sees a limit coming and a zone in drift without a CLI command.
- Target: no number (owner pick, grill Q4, 2026-12-01). What shows that it worked: the headless browser check in Phase 5 opens the page with the PIN and shows the cards, the charts and a new poll, in both themes and two window sizes.

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Order | After plan 0005. The usage section needs `usage_samples`. Owner pick, 2026-12-01. |
| Access | Tailnet only, the same way the owner opens the Dokploy panel: `http://<host tailnet IP>:<port>`. `docker-compose.yml` publishes `${FLAREALOY_WEB_BIND:-127.0.0.1}:${FLAREALOY_WEB_HOST_PORT:-8080}:8080`. The owner sets `FLAREALOY_WEB_BIND` to the host's tailnet IP in Dokploy, so the IP stays out of the repo. With no value, the port opens on the host only. Never publish on all addresses: Docker bypasses `ufw`, so the page would be public. No Dokploy domain and no `tailscale serve`. Owner pick, grill Q12, 2026-12-01. |
| Tailnet IP at boot | Docker cannot publish a port on an IP address that does not exist yet. The README tells the owner to make Docker start after `tailscaled` (a systemd `After=tailscaled.service` override for `docker.service`) and to open the page after a host reboot. Grill Q17 default. |
| PIN | `FLAREALOY_WEB_PIN` in Dokploy. When it is not set, the web server does not start, and `flarealoy run` logs one line that says so. A PIN shorter than 6 characters stops `flarealoy run` with exit code 2. The server compares the PIN in constant time. No user accounts and no other auth system. Owner pick, 2026-12-01 (PIN); 6 characters is the agent default. |
| Wrong PIN limit | After 5 wrong PINs in 15 minutes, the server refuses every PIN for 15 minutes and logs one line. The limit is global. A lockout also locks out the owner for 15 minutes, which is acceptable because only tailnet devices reach the page. Grill Q11 default. |
| Session | A correct PIN gives a random 32-byte session token in memory, in a cookie with `HttpOnly`, `SameSite=Strict`, `Path=/` and `Max-Age=2592000`. The server forgets a token after 30 days, and a restart of the service ends every session. Owner pick, grill Q1, 2026-12-01. |
| Cookie over HTTP | The cookie gets `Secure` only on an HTTPS request. Browsers refuse a `Secure` cookie on `http://` to a tailnet IP, and WireGuard already encrypts the traffic on the tailnet. Grill Q13 default. |
| Read-only | The page has no write action. The server accepts `GET` for the page, the data and the assets, and `POST` for the PIN and the log out only. Every other method gets 405. `security apply --write` and `restore` stay CLI only, because the container also holds the write token. Owner pick, 2026-12-01. Changed by the owner on 2026-12-01: the page also takes `POST /api/run`, the Run now button of each job in the Service panel. It asks the scheduler to run one of its jobs now. It needs a session, a JSON body and the page's own origin, and it never writes to Cloudflare. |
| Security headers | Every response has `Content-Security-Policy: default-src 'self'` (no inline script and no outside source) and `X-Frame-Options: DENY`. `/api/overview` has `Cache-Control: no-store`. Grill Q8 default. |
| Server | `node:http` in `src/node/web.ts`, started by `flarealoy run` next to the scheduler, on `FLAREALOY_WEB_PORT` (default `8080`) in the container. No web framework. The server stops with the scheduler on SIGTERM. |
| Failure isolation | A web server error is logged and never stops the jobs. When the port cannot open, `flarealoy run` logs one line and runs the jobs without the page. The alerts matter more than the page. Grill Q6 default. |
| Routes | `GET /` (the page, or the PIN screen without a session), `POST /login`, `POST /logout`, `GET /api/overview` (JSON, 401 without a session), `POST /api/run` (added 2026-12-01: `{"job": "<name>"}`, answers with the recorded run), `GET /assets/<file>`. |
| Data | `GET /api/overview` gives one JSON document: the accounts with their usage today, the 7-day and 90-day series, the zones with their last security state, the last run of each job, and the last 20 sent alerts. The browser asks for it every 60 seconds. The data changes every 15 minutes, so faster polling gives nothing. |
| View model | Each module builds its own section from its store: `src/modules/usage/core/overview.ts` and `src/modules/security/core/overview.ts`. `src/core/overview.ts` builds the service section and joins them. All three are pure, so the purity check covers them. The SQL lives in each module's `store-sql.ts`. |
| Page | One HTML page, one CSS file and one browser JavaScript file in `src/web/`, copied to `dist/web/` by the build script. The server renders the first HTML from the view model, so the page shows data before the first poll. The browser script swaps in new data and draws the charts. No React, no bundler and no build step for the page. |
| Charts | uPlot 1.6.32 (MIT), a runtime dependency pinned to that exact version. The build copies its minified files from `node_modules` to `dist/web/`. The page loads nothing from a CDN, so it works with no internet access past the tailnet. |
| Usage charts | For each account and metric: today's total over the hours of the day, the same line for each of the last 7 days in a lighter color, and the limit as a horizontal line. A bar under each card shows today's percent. A 90-day chart shows the highest total of each day. |
| History start | The charts start on the deploy day of the usage module, because plan 0005 has no backfill (grill of plan 0005, 2026-12-01). A chart with less than 7 days shows only the days it has. |
| Time zone | Every time on the page is UTC and ends in `UTC`, because the limits reset at 00:00 UTC. Each usage card shows a "resets in 3h 12m" countdown. Owner pick, grill Q2, 2026-12-01. |
| Themes | Dark and light, with a toggle on the page. The choice is kept in the browser's `localStorage`. With no stored choice, the page follows the device setting (`prefers-color-scheme`). Owner pick, grill Q3, 2026-12-01; storage is grill Q16 default. |
| Zone links | Each zone row links to the zone in the Cloudflare dashboard, in a new tab. Grill Q7 default. |
| Empty sections | An empty section shows one line of text, for example "No usage data yet: usage.check has not run". Grill Q9 default. |
| Old data | Each usage card shows "data until HH:MM UTC" and turns grey when its data is older than 30 minutes (two job intervals), so a stopped job is visible. Each zone row shows the time of its last check. Grill Q10 default. |
| UI house rules | No `DESIGN.md` exists in the repo. New rules for this page: one column on a phone, a grid of account cards on a wide screen; the state colors are green (under 70% or in sync), yellow (70% to under 100%, drift or legacy) and red (100% or more, error); every color has a text label too, so the state is clear without color; external links open in a new tab. These rules can move into a `DESIGN.md` later. |
| Visual reference | Variant A, `/home/dev/mockups/flarealoy-web-monitor/variant-a.png` on the dev box, outside the repo: the usage cards in a grid on top, then the security zones and the service panel in two columns. The owner picked it on 2026-12-01 from 3 variants. Old data cards are grey, even where a mockup shows a green accent. |
| Tests | Vitest, as today. The view model functions get unit tests on an in-memory database with fixture rows. The first HTML render gets a snapshot test, as the security `render` step does. The server gets tests with `node:http` on port 0: the PIN screen, a wrong PIN, the lockout, a correct PIN and its cookie, `Secure` only on HTTPS, 401 on `/api/overview` without a session, 405 on `PUT`, and the security headers. |
| Browser check | No browser test in CI. In Phase 5 the build agent runs the headless Chromium on the dev box (with `verifykit`) against a local `flarealoy run` on a fixture database. It takes screenshots outside the repo, in a narrow and a wide window and in both themes. Owner pick, grill Q14, 2026-12-01. |
| Test environment | Every test, build and Docker command of the build runs under `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN`, and no command prints the environment, as in plan 0005. |

## Approach

The server runs in the same process as the scheduler, so it reads the same SQLite file through the same handle. The data writes happen every 15 minutes, and the page reads only, so lock waits stay short, as plan 0004 says for `docker exec`.

It reuses:

- `src/node/scheduler.ts` (`runService`) to start and stop the web server with the scheduler, on the same database handle and the same stop signal.
- `src/node/sqlite-store.ts` (`openDatabase`, `resolveDbPath`) for the database.
- `src/node/accounts-store.ts`, `src/node/alert-log.ts` (`list`) and `src/core/job-runs-sql.ts` for the accounts, the sent alerts and the job runs.
- The `runs` and `run_zones` tables of the security module (`src/modules/security/core/store-sql.ts`) for the last state of each zone. The `security.diff` job writes them once every 24 hours by default.
- `usage_samples` and `limitsFor` from plan 0005 for the usage cards.
- `scripts/copy-baseline.mjs` as the model for the build step that copies `src/web/` and the uPlot files to `dist/`.
- `test/security/render.test.ts` as the model for the snapshot test of the HTML.

Rejected: a separate web container. It needs a second process on the same SQLite file and a second Dokploy service, for no gain. Rejected: a React single page app with a bundler. It adds a build step and a dependency tree for one read-only page. Rejected: a public Dokploy domain with the PIN only. The page shows client account names and zone names. Rejected: `tailscale serve` for HTTPS. It adds a command on the host, and the owner already opens the Dokploy panel by tailnet IP and port.

### Phase 1: pick the look (#25) (built 2026-12-01)

Attended: the owner picks one mockup image.

- Make 2 or 3 mockup images of the page with Codex image generation (the owner's `codex-images` and `uikit` rules), in the style of Beszel: the account cards, the zone list, the service panel and the theme toggle, in dark and light, plus the PIN screen. Use example labels such as `example-shop` and `example.com`, never a real account or zone.
- Keep the images outside the repo. Record the pick and its date in the "Visual reference" row of this plan.

Done when: the "Visual reference" row names the picked image, its path outside the repo, and the date of the owner's pick.

### Phase 2: the web server and the PIN (#25) (built 2026-12-01)

- Add `src/node/web.ts`: the server, the routes, the PIN check, the wrong PIN limit, the sessions, the cookie rules, the security headers and the 405 rule.
- Start it from `runService` when `FLAREALOY_WEB_PIN` is set, and stop it on the stop signal. A web error or a port that cannot open is logged and does not stop the jobs. Add `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_PORT` to the top-level help.
- For now, `GET /` after the PIN shows a plain page with the text "flarealoy".

Done when: `pnpm test` passes with the server tests listed in the Tests row; `flarealoy run` with no `FLAREALOY_WEB_PIN` logs that the web page is off and runs the jobs as before; a PIN of 5 characters exits 2; a test with the port already in use shows one log line and a job run that still happens.

### Phase 3: the overview data (#25) (built 2026-12-01)

- Add the three view model functions and their SQL, and `GET /api/overview`.
- Keep the security section for zones even when the usage module has no accounts, and the usage section when no zone exists.

Done when: `pnpm test` passes with view model tests for an empty database, one account under 70%, one account over 100%, a paid account without overrides (not shown as at risk), data older than 30 minutes (marked old), zones in each security state, and a failed last job run; `GET /api/overview` with a session returns JSON that matches the zod schema of the overview; `pnpm test test/core/purity.test.ts` passes.

### Phase 4: the page (#25) (built 2026-12-01)

- Add `src/web/index.html`, `src/web/style.css` and `src/web/app.js` from the picked mockup, with the dark and light themes, the toggle and the UTC times.
- Render the first HTML on the server from the view model. The browser script asks for `/api/overview` every 60 seconds and draws the uPlot charts.
- Copy `src/web/` and the uPlot files to `dist/web/` in the build.

Done when: the snapshot test of the first HTML passes; `pnpm build` puts `index.html`, `style.css`, `app.js` and the uPlot files in `dist/web/`; `npm pack --dry-run` lists them.

### Phase 5: Docker, access and the browser check (#25) (built 2026-12-01)

- Publish the web port in `docker-compose.yml` as `${FLAREALOY_WEB_BIND:-127.0.0.1}:${FLAREALOY_WEB_HOST_PORT:-8080}:8080`, with `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_PORT` in the environment list.
- Add a README section: set `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_BIND` (the host's tailnet IP) in Dokploy, make Docker start after `tailscaled`, then open `http://<tailnet IP>:8080` from a tailnet device. Say that a bind on all addresses makes the page public.
- Run the browser check from the Browser check row: the PIN screen, a wrong PIN, a correct PIN, the cards and the charts, the theme toggle, and a new poll after 60 seconds.

Done when: `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_WRITE_TOKEN docker compose config` shows the web port on `127.0.0.1` with no `FLAREALOY_WEB_BIND`, and on the given address with `FLAREALOY_WEB_BIND=192.0.2.10`; the browser check has screenshots of the PIN screen and the page with fixture data, in a narrow and a wide window and in both themes; the README section exists.

## Open questions

None. The grill on 2026-12-01 settled every open question of the draft, with no deferred decision.

## Non-goals

- Write actions on the page: apply, restore, approve, reject, account edits.
- User accounts, roles, OAuth or any other auth system past the PIN.
- Access from the public internet, and HTTPS on the tailnet.
- A load time target. The owner chose no number.
- Alerts from the page. The ntfy channel and Uptime Kuma stay the alert path.
- A Prometheus `/metrics` endpoint. It stays on the later list of IDEA.md.
