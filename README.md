# Flarealoy

Flarealoy manages and monitors Cloudflare accounts. It has one command, `flarealoy`, with modules:

- The `security` module keeps a set of Cloudflare zones on one security baseline. You write the rules once in a baseline. Flarealoy applies them to each zone, checks every zone for drift on a schedule, sends an alert when a zone drifts, and shows the state of all zones on one screen. Every edit to the baseline or a zone inventory is a revision you can list, diff and roll back.
- The `usage` module alerts before an account reaches a Cloudflare plan limit. It detects the plan of each account (Free or Workers Paid) from Cloudflare, reads the usage of Workers, KV, Hyperdrive, D1, Durable Objects and Queues, and compares it with the limits of that plan: the Free daily limits, or the amounts that Workers Paid includes in each billing period. A limit you set for the account replaces the plan limit. See [Usage metrics](#usage-metrics) for the plans and the limits. `flarealoy usage check` prints the usage now.

The security module targets the Cloudflare Free plan: 5 custom rules, 1 rate limiting rule with a 10 second period, and no `matches` operator.

Flarealoy keeps all its data (the accounts, the baseline, each zone's inventory, the backups, the drift runs, the usage samples and the sent alerts) in one SQLite file. In normal use that file is on your server, in the Docker volume of the `flarealoy run` service, and you run every command in that container over SSH.

> [!WARNING]
> Flarealoy was called flarewall before 2026-11-25. The `mimukit/flarewall` GitHub URL now opens this repo. No `flarewall` package was ever published to npm, and this project publishes none: install `flarealoy`, and do not install a package named `flarewall`. To bring your old data, see [Move your flarewall data](#move-your-flarewall-data).

## Install

Flarealoy needs Node 22.13 or later, for `node:sqlite`.

```sh
npm install -g flarealoy
```

A local install with a local database is for development and tests only. For real use, run the service on a server, as the next section says, and keep one database there.

## Server setup

The repo ships a `Dockerfile` and [`docker-compose.yml`](docker-compose.yml). The compose file has one `flarealoy` service that builds the image from this repo, runs `flarealoy run`, and keeps the database on the named volume `flarealoy-data`, mounted at `/data`. The image sets `FLAREALOY_DB=/data/flarealoy.sqlite`, runs as the non-root `node` user, and includes `vi` for `flarealoy security edit`.

To deploy with [Dokploy](https://dokploy.com):

1. Create a Dokploy compose app from this repo, with `docker-compose.yml` as the compose file. Dokploy builds the image; there is no image registry.
2. Set the environment values in Dokploy: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_WRITE_TOKEN`, the ntfy variables from [Alerts](#alerts), and `FLAREALOY_WEB_PIN` and `FLAREALOY_WEB_BIND` from [The web monitor](#the-web-monitor). Never write a token or the PIN into the compose file.
3. Add a Dokploy volume backup for the `flarealoy-data` volume. Flarealoy does not copy the database file itself.
4. Deploy. The service creates `/data/flarealoy.sqlite`, runs every job on its interval and logs one line for each run. It stops cleanly on SIGTERM. Until the database holds a baseline, each `security.diff` run logs an error line; this stops after step 6 or step 8.
5. Add the [shell function](#run-commands-over-ssh) on each machine you work from.
6. Run `flarealoy init` once through the shell function. It checks the database and prints `database ready`. To bring flarewall data, do [the data move](#move-your-flarewall-data) now, before the next steps.
7. Run `flarealoy test-alert` to check the alert channel.
8. When you did the data move, skip `flarealoy security init`: the import brought your baseline, and `security init` refuses a database that holds one. Otherwise run `flarealoy security init` to write the default baseline. Then run `flarealoy security add <zone>` for each new zone. Set the host roles with `flarealoy security edit <zone>` before you apply.

The service and every `docker exec` command share the one file in the one container. A command waits up to 5 seconds for a lock, and the service writes once per job run, so lock waits are short.

These variables set the job intervals. Each takes a value such as `15m`, `24h` or `1d`, or `off` to drop the job. Set them as environment values in Dokploy; `docker-compose.yml` passes them to the container. A variable that is not in the compose `environment:` block never reaches the container.

| Variable | Job | Default |
|----------|-----|---------|
| `FLAREALOY_SECURITY_DIFF_INTERVAL` | `security.diff`: diffs every inventory zone with the read token, records the run as `flarealoy security diff` does, and sends the drift alerts | `24h` |
| `FLAREALOY_HEARTBEAT_INTERVAL` | `core.heartbeat`: does nothing, so its log line shows that the service runs | `24h` |
| `FLAREALOY_USAGE_CHECK_INTERVAL` | `usage.check`: detects the plan of every account, reads its usage with its read token, stores one sample per metric, and sends the plan and plan limit alerts | `15m` |

Two more variables change `usage.check`. Set them in Dokploy too.

| Variable | What it does | Default |
|----------|--------------|---------|
| `FLAREALOY_USAGE_RETENTION` | `usage.check` deletes the usage samples older than this age in each run, such as `30d`. `off` is not valid. | `90d` |
| `FLAREALOY_USAGE_HEARTBEAT_URL` | A push monitor URL, such as an Uptime Kuma or Gatus push URL. After each `usage.check` run without failures, the job sends a GET to it, so the monitor alerts you when the pushes stop. The URL holds a secret token: flarealoy names only its host in errors. | none |

## The web monitor

`flarealoy run` also serves a web monitor with three kinds of pages. Every page has the same header: the brand (a link to the overview), the time of the data, the service status item, the theme toggle and `Log out`. Each page asks the server for new data every 60 seconds. Open the pages only from your tailnet, the same way you open the Dokploy panel.

The overview (`/`) has one Accounts table with one row per account. Each row shows:

- The plan as a pill with the text `Paid` or `Free`. The pill shows the plan in use; a plan you set by hand looks the same, and only the Settings tab shows the source.
- A meter for each of six metrics: Hyperdrive, Workers requests, and KV reads, writes, deletes and lists. On a free account the meter shows the percent of the daily limit. On a paid account it shows the percent of the amount included in the billing period. A total with no limit, such as Hyperdrive on Workers Paid, shows the total (for example `2.4M`) over `no limit`.
- The Other column: the metric with the highest percent among the metrics without a column (Workers CPU time, D1, Durable Objects and Queues), with its name over its percent and meter. A tie goes to the first metric in the [table of metrics](#metrics-and-limits). When none of them has both a limit and data, it shows `no data`.
- A Security cell with the zone count and a badge for each zone state that needs action (drift, legacy, error).
- Resets in: the time until the limits reset, to the next 00:00 UTC on a free account and to the end of the billing period on a paid account, as `9h 28m` under one day and `21d 9h` from one day on.
- The time of the newest data.

The dot before the account name shows the worst state of the row. The filter box above the table filters the rows by text, and a click on a column header sorts the table. A click on an account opens its page.

The account page (`/account/<account ID>`) has a header with the account state, the plan pill, the zone count, the reset time and the data time, and four tabs:

- Usage has one chart for each usage metric; the range picker shows today by hour or the highest total of each of the last 7, 30 or 90 days. On a free account, each chart shows the daily limit as a line. On a paid account, the charts show the day totals with no limit line, because the limit counts the whole billing period; the subtitle gives the period total against the included amount, such as `This period 12,000,000 / 10,000,000 included (120%) · estimated overage $0.60`. The cost part shows only above $0.
- Zones lists the zones of the account with their check state, the change count, the time of the last check and a link to the zone in the Cloudflare dashboard.
- Alerts lists the sent alerts of the account.
- Settings (`?tab=settings`) has the plan control with three buttons: Auto, Free and Paid. The button in use has a checkmark. Under the buttons, the tab shows the plan that Cloudflare reports (`Paid`, `Free`, or `not detected` with the detection error), the source (`Auto, follows Cloudflare` or `Manual, set by hand`) and the end of the billing period.

A click on Free or Paid in the Settings tab sets the plan by hand. A click on Auto goes back to detection: the plan stays as it is until the next `usage.check` run, and until then the tab says `Detects on the next check`. The control changes only the flarealoy database, never the subscription in Cloudflare. The buttons need scripts; without scripts, the tab shows the values read-only. Limit overrides stay in the CLI.

The Settings tab sends `POST /api/account-plan` with a JSON body such as `{"accountId": "<account ID>", "plan": "auto"}`, where the plan is `auto`, `free` or `paid`. The route has the same checks as `POST /api/run`: it answers 401 without a session, 403 for a request from another origin, 415 for a body that is not `application/json`, 400 for a body that is not a JSON object or has no account ID or a bad plan, and 404 for an unknown account. A change answers 200 with the account ID, the plan and the source, and the service logs one line, such as `plan of example-a (<account ID>): paid (manual)` or `plan of example-a (<account ID>): auto`.

The service page (`/service`) opens from the service status item in the header. That item has a green dot when the last run of every job is ok, a red dot when one failed, and a grey dot when no job has run. The page has a Jobs table (the job, its schedule such as `every 15 min` or `daily`, the state of its last run, the time of that run and its error) and a table of the last 20 sent alerts, newest first.

Each job row on the service page has a Run now button. It runs that job at once in the service, as `flarealoy job run <name>` does, and the page shows the new data when the run ends. The button never writes to Cloudflare: `usage.check` and `security.diff` only read, store their results in the database and send their alerts. A click while the job already runs waits for that run, so a job never runs twice at the same time. `security apply --write` and `security restore --write` stay CLI only. The only other write on the page is the plan control of the Settings tab, which writes to the flarealoy database only.

| Variable | What it does | Default |
|----------|--------------|---------|
| `FLAREALOY_WEB_PIN` | The PIN of the page, 6 characters or more. With no value the page is off, and `flarealoy run` logs one line that says so. A shorter PIN stops `flarealoy run` with exit code 2. | not set |
| `FLAREALOY_WEB_BIND` | The host IP address that Docker publishes the page on. Set it to the host's tailnet IP. With no value the page opens on the host only (`127.0.0.1`). | `127.0.0.1` |
| `FLAREALOY_WEB_HOST_PORT` | The host port of the page. | `8080` |
| `FLAREALOY_WEB_PORT` | The port of the page inside the container. Keep `8080`, because the compose file maps the host port to container port 8080. | `8080` |

To turn on the page:

1. Set `FLAREALOY_WEB_PIN` in Dokploy to a PIN of 6 characters or more. The PIN is a secret: never write it into the compose file.
2. Set `FLAREALOY_WEB_BIND` in Dokploy to the host's tailnet IP. `tailscale ip -4` on the host prints it.
3. Make Docker start after `tailscaled`. Docker cannot publish a port on an IP address that does not exist yet, so at boot it must wait for the tailnet IP. Run `sudo systemctl edit docker.service` on the host and add the override below, then run `sudo systemctl daemon-reload`.
4. Deploy the service in Dokploy.
5. Open `http://<tailnet IP>:8080` from a device on your tailnet and enter the PIN.

```ini
[Unit]
After=tailscaled.service
Wants=tailscaled.service
```

After a host reboot, open the page again to check that it loads. When it does not load, the tailnet IP was not ready when Docker started the container; restart the service in Dokploy.

Never set `FLAREALOY_WEB_BIND` to `0.0.0.0` or leave out the IP address in the ports entry. A bind on all addresses makes the page public on the internet, because Docker writes its own firewall rules and bypasses `ufw`. The page shows your account labels and zone names.

After 5 wrong PINs in 15 minutes, the server refuses every PIN for 15 minutes, also the correct one, and logs one line. The limit counts the wrong PINs from all devices together. A correct PIN gives a session cookie that lasts 30 days. The server keeps the sessions in memory, so a restart or a deploy of the service ends every session and you enter the PIN again. The `Log out` button ends the session of that browser.

## Run commands over SSH

Put this shell function in the shell startup file (`~/.bashrc` or `~/.zshrc`) of each machine you work from. Replace `<host>` with the SSH name of the Dokploy server.

```sh
flarealoy() {
  ssh -t <host> "docker exec -it -e EDITOR \$(docker ps -qf label=com.docker.compose.service=flarealoy) flarealoy $([ $# -gt 0 ] && printf '%q ' "$@")"
}
```

- The `docker ps` part runs on the server. It finds the container by its compose service label, because Dokploy sets the compose project name.
- `-e EDITOR` passes the server shell's `EDITOR` to the container when it is set. Otherwise the image default, `vi`, opens for `flarealoy security edit`.
- With the function, `flarealoy security status` on your machine runs `flarealoy security status` in the container on the server.

The function uses `-t`, so it cannot read stdin from a pipe. To pipe a file into a command, such as `flarealoy import -` or `flarealoy security propose <zone> -`, run `docker exec -i` without `-t`:

```sh
ssh <host> 'docker exec -i $(docker ps -qf label=com.docker.compose.service=flarealoy) flarealoy import -' < old.json
```

## Move your flarewall data

Skip this section when you never used flarewall.

Flarealoy does not open the flarewall database file. It loads a flarewall export. When `FLAREWALL_DB` is set, every `flarealoy` command stops with a message that names these steps, so unset it after the move.

1. On the machine that holds the old flarewall file, build flarewall from the `flarewall-v0.1.0` tag of this repo: `git checkout flarewall-v0.1.0`, then `pnpm install` and `pnpm build`.
2. Export the old data with that build: `node dist/cli/main.js export old.json`. It reads `FLAREWALL_DB` (or the flarewall default path) and never writes the old file.
3. Load the export into the empty server database: `ssh <host> 'docker exec -i $(docker ps -qf label=com.docker.compose.service=flarealoy) flarealoy import -' < old.json`. The database must hold no rows: run the import before `flarealoy security init` and `flarealoy account add`.
4. Check the result: `flarealoy security log` lists the same revision ids as `flarewall log` did, and `flarealoy security backups <zone>` lists the same backup ids.
5. Delete `old.json`. It holds your private data.

`import` loads into an empty database only and never merges. An import runs in one transaction, so a failed import leaves the database empty: fix the cause and run the import again. The old flarewall file stays as it was, so you can go back to the `flarewall-v0.1.0` build at any time.

## Commands

Top-level commands:

| Command | What it does |
|---------|--------------|
| `flarealoy init` | Creates the database file when it is missing and runs every module migration. |
| `flarealoy account add <account-id> --label <text> [--plan auto\|free\|paid] [--token-env <NAME>]` | Adds a Cloudflare account. `--plan auto` is the default: the account starts as `free`, and the next `usage.check` run sets the plan that Cloudflare reports. `--plan free` or `--plan paid` sets the plan by hand. `--token-env` names the variable that holds the read token of this account; see [Tokens](#tokens). |
| `flarealoy account list` | Prints one line per account: ID, plan (`free` or `paid`), plan source (`auto` or `manual`), token variable and label. Then, when the account has them: `detected <plan>` (the plan that Cloudflare reports), `period end <YYYY-MM-DD>` (the end of the billing period), `limits <metric>=<n>` (the limit overrides) and `plan error: <text>` (the last detection error). |
| `flarealoy account set <account-id> [--label <text>] [--plan auto\|free\|paid] [--token-env <NAME>] [--limit <metric>=<n\|default>]...` | Changes an account. `--plan free` or `--plan paid` sets the plan by hand, and `--plan auto` goes back to detection; see [The plan of an account](#the-plan-of-an-account). `--token-env CLOUDFLARE_API_TOKEN` goes back to the default. `--limit hyperdrive.queries=200000` replaces the limit of one usage metric for this account: the daily limit on a free account, the amount included in the billing period on a paid account. `--limit hyperdrive.queries=default` goes back to the plan limit. Repeat `--limit` for more metrics. |
| `flarealoy account remove <account-id>` | Removes an account. |
| `flarealoy export <file>` | Writes every table of every module to one new JSON file, with mode 0600. It never overwrites a file. |
| `flarealoy import <file\|->` | Loads an export file, or stdin for `-`, into an empty database. It also loads a flarewall export. It never merges. |
| `flarealoy test-alert` | Sends one test alert through the configured alert channel. |
| `flarealoy run` | Runs every registered job on its interval until SIGTERM or SIGINT. With `FLAREALOY_WEB_PIN` set, it also serves [the web monitor](#the-web-monitor). The Docker image runs this command. |
| `flarealoy job list` | Prints each job that `flarealoy run` runs, with its interval and its last run. A job with its interval set to `off` is not listed. |
| `flarealoy job run <name>` | Runs one job once now, such as `usage.check` or `security.diff`, and records the run as the service does. The service then waits one full interval from this run. Exit code 0 when the run passed and 1 when it failed. The command runs in its own process, so it does not wait for a run of the same job in the service; the Run now button on [the web monitor](#the-web-monitor) does. |

Usage commands:

| Command | What it does |
|---------|--------------|
| `flarealoy usage check [<account-id>]` | Reads the usage of every account, or of one, with the account's read token, and prints one table: account label, metric, used, limit, percent, projected total and the time to the reset. It uses the stored plan and period and does not detect the plan. A free account counts today (UTC) against the Free daily limits, and projects to 00:00 UTC. A paid account counts its billing period against the included amounts and projects to the period end: USED is the period total (with ` (partial)` for a period longer than 32 days), LIMIT is the included amount or `no limit`, and RESETS IN gives the time left and the end date, such as `17d 13h (2026-12-23)`. When a paid account prints, the table adds the columns COST (the estimated overage cost now) and PROJ. COST (at the period end). A storage gauge prints `-` for the projection and the reset, and on a paid account its COST is the estimated cost of one month at that size. A failed read, or a failed request for one product, prints the account and the error on stderr, and the other rows still print. |

Security zone commands:

| Command | What it does |
|---------|--------------|
| `flarealoy security init` | Writes the default baseline as revision 1, and creates the database file when it is missing. It refuses when the file already holds a baseline. |
| `flarealoy security add <zone>` | Writes the first inventory revision for a zone with no entry. The zone's proxied hostnames go in as comments. |
| `flarealoy security status [zone...]` | Prints one row per zone: name, plan, and state (`in sync`, `drift`, `legacy`, `not managed`, or `error`). Covers every zone by default. |
| `flarealoy security diff [zone...]` | Prints the changes per zone, plus the unowned and legacy rules. Covers every zone by default. It records the run (one row per zone) unless you pass `--no-record`. |
| `flarealoy security apply <zone...>` or `flarealoy security apply --all` | Sends the rendered baseline to the zones. Without `--write` it is a dry run that prints what it would send. |
| `flarealoy security tui` | Opens the terminal UI: every zone's state and diff on one screen, with dry run, apply, and add keys. Press `?` for the keys. It needs a terminal. |
| `flarealoy security restore <zone> <backup-id>` | Sends a stored backup back to a zone. Without `--write` it is a dry run that prints what it would send. |
| `flarealoy security backups <zone>` | Lists the stored backups of a zone, with their ids. |

Security revision commands:

| Command | What it does |
|---------|--------------|
| `flarealoy security edit <zone>` or `flarealoy security edit --baseline` | Opens the current text in `$EDITOR` (`$VISUAL` first, `vi` when neither is set). An invalid file opens again with the error at the top; an empty file cancels. Flarealoy prints the diff and saves an approved revision. |
| `flarealoy security propose <zone> <file>` or `flarealoy security propose --baseline <file>` | Writes a pending revision for the owner to approve and prints its id. `<file>` can be `-` for stdin. |
| `flarealoy security approve <id>` and `flarealoy security reject <id>` | Decide a pending revision. Approval refuses a revision whose parent is no longer the current revision; propose it again. |
| `flarealoy security log [zone]` | Lists the revisions, oldest first: id, time, document, status, author, and message. |
| `flarealoy security show <id>` | Prints one revision: a comment header, then the YAML text. |
| `flarealoy security revert <id>` | Saves the text of an older approved revision as a new revision. Nothing is deleted. |

`flarealoy security export` and `flarealoy security import` moved to the top level: run `flarealoy export` and `flarealoy import`.

Security flags:

- `--all` makes `apply` cover every inventory zone. `apply` needs zone names or `--all`.
- `--write` makes `apply` and `restore` send the writes. Each zone gets a backup first, then a confirmation prompt, then the writes, then a read-back. It needs `CLOUDFLARE_WRITE_TOKEN`.
- `--yes` skips the per-zone prompt. With `--write`, no terminal on stdin, and no `--yes`, the command refuses to start.
- `--no-record` makes `diff` skip the run record.
- `--baseline` makes `edit` and `propose` work on the baseline in place of a zone inventory.
- `-m <text>` or `--message <text>` sets the revision message for `edit`, `propose`, and `revert`.
- `--author <word>` sets the author on `propose`. It defaults to `skill`; `add`, `edit`, `revert`, and the TUI write `owner`.

Every command prints its usage with `--help`, for example `flarealoy security --help`.

`apply` keeps every rule that has no `flarewall_` ref, after the Flarealoy rules. It replaces the rules the old `cf-security-setup.sh` script wrote and keeps their rule `id`. Before any write it checks the Free plan limits (5 custom rules, 1 rate limiting rule, 10 redirect rules) on the total of Flarealoy and other rules, and skips a zone that would go over. A failure in one zone is reported, and the run continues with the next zone.

Each backup is one row in the database: the zone's ruleset phases, `always_use_https`, `browser_check`, and Bot Fight Mode as JSON. Flarealoy prints the backup id. Every backup stays; there is no prune.

## Usage metrics

The `usage` module measures each account against the limits of its plan: the Free plan or Workers Paid. Use the metric ID in `flarealoy account set --limit`.

### The plan of an account

Each account stores a plan (`free` or `paid`) and a plan source (`auto` or `manual`). Each `usage.check` run reads the subscriptions of every account (`GET /accounts/<account ID>/subscriptions`) with the account's read token, before it reads the usage. The read token needs the "Billing: Read" permission for this; see [Tokens](#tokens).

- Cloudflare reports an account as paid when one subscription has the rate plan `workers_paid` in the state `Paid`, `Provisioned`, `Trial` or `AwaitingPayment`. Any other list of subscriptions makes it free, also a `workers_paid` subscription in the state `Cancelled`, `Failed` or `Expired`.
- The job stores this detected plan and the billing period of the `workers_paid` subscription (`current_period_start` to `current_period_end`) for every account.
- An `auto` account also takes the detected plan as its plan, so a plan change in the Cloudflare dashboard reaches flarealoy in one `usage.check` run, 15 minutes at the default interval.
- A `manual` account keeps the plan you set. `flarealoy account list` and the Settings tab still show the detected plan.

`flarealoy account set <account-id> --plan free` or `--plan paid` sets the plan by hand and makes the source `manual`. `--plan auto` makes the source `auto` again and keeps the current plan until the next `usage.check` run. The Settings tab of [the web monitor](#the-web-monitor) does the same.

When the plan read fails (a 403 because the token has no "Billing: Read", a network error, or an answer that flarealoy does not know), the job keeps the stored plan and period and stores the error in the account. `flarealoy account list` prints it as `plan error: <text>`, and the Settings tab shows it. The run line of `usage.check` is an error.

The plan alerts:

| Alert | Severity | When |
|-------|----------|------|
| `<label>: plan changed to Paid` (or `Free`) | `info` | Detection changes the plan of an `auto` account. |
| `<label>: plan reads fail` | `warning` | A plan read fails. It goes out once for each error episode, and no recovery alert follows; the next read that works clears the error. |

A missing read token is a failed plan read and a failed usage read, so the account gets two warnings: `plan reads fail` and `usage reads fail`.

### The period of a limit

- A Free limit counts one UTC day, from 00:00 to 00:00 UTC. Storage is the exception: it is a total, and it does not reset.
- A Workers Paid amount counts one billing period, from `current_period_start` to `current_period_end` of the `workers_paid` subscription, as Cloudflare gives them. Usage above the included amount costs the overage price.
- When flarealoy knows no billing period, or the stored period does not hold the current time, it uses the calendar month (UTC).
- One GraphQL read covers at most 32 days. A period longer than 32 days is read from its end minus 32 days, and `usage check` marks its total `(partial)`.

### Metrics and limits

The Free limits of the first six metrics were checked against the Cloudflare docs on 2026-12-01; the other Free limits and all Workers Paid amounts and prices were checked against the Cloudflare pricing pages on 2026-12-05.

| Metric ID | Metric | Free limit per day | Workers Paid included per period | Workers Paid overage | Source |
|-----------|--------|--------------------|----------------------------------|----------------------|--------|
| `hyperdrive.queries` | Hyperdrive queries | 100,000 | no limit | none | [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/) |
| `workers.requests` | Workers requests | 100,000 | 10,000,000 | $0.30 per million | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| `kv.reads` | KV reads | 100,000 | 10,000,000 | $0.50 per million | [KV limits](https://developers.cloudflare.com/kv/platform/limits/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| `kv.writes` | KV writes | 1,000 | 1,000,000 | $5.00 per million | [KV limits](https://developers.cloudflare.com/kv/platform/limits/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| `kv.deletes` | KV deletes | 1,000 | 1,000,000 | $5.00 per million | [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| `kv.lists` | KV lists | 1,000 | 1,000,000 | $5.00 per million | [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| `workers.cpu` | Workers CPU time | none | 30,000,000 ms | $0.02 per million ms | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| `d1.rows_read` | D1 rows read | 5,000,000 | 25,000,000,000 | $0.001 per million | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| `d1.rows_written` | D1 rows written | 100,000 | 50,000,000 | $1.00 per million | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| `d1.storage` | D1 storage | 5 GB total | 5 GB | $0.75 per GB-month | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| `do.requests` | Durable Objects requests | 100,000 | 1,000,000 | $0.15 per million | [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| `do.duration` | Durable Objects duration | 13,000 GB-s | 400,000 GB-s | $12.50 per million GB-s | [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| `do.rows_read` | Durable Objects rows read | 5,000,000 | 25,000,000,000 | $0.001 per million | [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| `do.rows_written` | Durable Objects rows written | 100,000 | 50,000,000 | $1.00 per million | [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| `do.storage` | Durable Objects storage | 5 GB total | 5 GB | $0.20 per GB-month | [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| `queues.operations` | Queues operations | 10,000 | 1,000,000 | $0.40 per million | [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) |

The units:

- Workers CPU time is in milliseconds: the GraphQL field `sum.cpuTimeUs` divided by 1,000.
- Durable Objects duration is in GB-s, as the GraphQL field `durableObjectsPeriodicGroups.sum.duration` gives it, with no conversion.
- Storage is in bytes, with 1 GB = 1,000,000,000 bytes. D1 storage adds up the newest size of each database, because the 5 GB is a total for the account.

The alert levels are the same on both plans: 70% of the limit sends an `info` alert, 90% a `warning`, and 100% a `critical` alert. A total that the job projects past the limit at the reset sends a `warning`, once the total is at 25% of the limit or more. The projection uses the rate of the last 60 minutes (the last full hour for D1, which has hourly data only). Each level alerts once a day on a free account and once a billing period on a paid account.

A paid alert speaks of the included amount and gives the estimated overage cost: the total above the included amount, times the overage price. It never says that Cloudflare blocks traffic. The cost is an estimate from the public prices only: flarealoy does not read invoices, and the cost leaves out the $5 base price of Workers Paid. A limit override changes the alert levels of a paid account, but the cost still counts from the amount that Cloudflare includes.

Hyperdrive has no limit on Workers Paid. The job still reads and stores its period total, sends no alert for it, and the web monitor shows the total with `no limit`. Workers CPU time has no Free limit, so a free account reads it only when you set a limit override for it.

D1 storage and Durable Objects storage are gauges, not totals. The job reads the newest size of the last 2 days and measures it against 5 GB on both plans, with no projection. Each level alerts once a UTC day while the size stays above it. On a paid account, the alert gives the estimated storage cost of one month at that size. The Durable Objects storage gauge reads `durableObjectsStorageGroups`. Durable Objects with the SQLite storage backend can report their size in another dataset, which flarealoy does not read yet.

Each `usage.check` run sends one GraphQL request for each product (Hyperdrive, Workers, KV, D1, Durable Objects and Queues), so 6 requests for each account, plus the subscriptions read. At the default 15-minute interval that is 576 GraphQL requests and 96 subscriptions reads a day for each account, plus a closing read of the previous day after 00:00 UTC. When one product request fails, the job keeps the metrics of the other products, sends one `usage reads fail` alert for the account, and the run line is an error.

The job stores one day sample for each metric of every account, and a paid account also gets one period sample for each metric, with the period start as its day. A sample with `limit_value` 0 has no limit: Hyperdrive on Workers Paid, and the day samples of a paid account, whose limit counts the period.

## Exit codes

| Command | 0 | 1 | 2 |
|---------|---|---|---|
| `security status`, `security diff` | every zone in sync or not managed | a zone has drift or legacy rules | an error, such as an API failure or a bad data file |
| `security apply`, `security restore` | every zone succeeded or was declined | not used | a zone failed (limit, API error, read-back mismatch), a missing token, or a usage error |
| `test-alert` | the channel accepted the message | the delivery failed | no channel is configured, the database is missing, or a usage error |
| `usage check` | every read worked | a read failed, such as a GraphQL error, a failed request for one product, or a missing token | the database is missing, an unknown account ID, or a usage error |
| `security tui` | quit, and no write failed | not used | a write failed, or stdin is not a terminal |
| every other command | done | not used | an error, a refusal, or a usage error |

## Tokens

Flarealoy reads Cloudflare API tokens from environment variables only, and never writes a token to a file. A `wrangler` or `cf` login will not work, since those OAuth scopes have no access to WAF rules, zone settings, or Bot Management.

| Variable | Used by |
|----------|---------|
| `CLOUDFLARE_API_TOKEN` | The read token: `security add`, `status`, `diff`, the dry runs of `apply` and `restore`, the TUI, the `security.diff` job, `usage check`, and the `usage.check` job (the usage and the plan detection). When only `CLOUDFLARE_WRITE_TOKEN` is set, reads use that one. |
| `CLOUDFLARE_WRITE_TOKEN` | The write token: `security apply --write`, `security restore --write`, and the TUI write keys. Without it they refuse, for example with `security apply --write needs CLOUDFLARE_WRITE_TOKEN`. |
| The variable an account names with `--token-env` | The read token for that account, when the main read token cannot see it. Flarealoy stores the variable name, never the token. `usage check` and the `usage.check` job read it for that account, so this token needs the two account permissions of the read token too. The security commands and the `security.diff` job use `CLOUDFLARE_API_TOKEN`. On the server, the variable also reaches the container only when you add it to the compose `environment:` block. |

On the server, set both tokens as environment values in Dokploy. Make each one a user token scoped to the zones you manage:

| Permission | Read token | Write token | Used by |
|------------|------------|-------------|---------|
| Zone Read | yes | yes | every zone command: the zone list and plan |
| DNS Read | yes | yes | `add` (proxied hostnames), and every check, which renders the rules from the zone's DNS records |
| Zone WAF | Read | Edit | the custom rules and rate limiting rule phases |
| Single Redirect (Dynamic URL Redirects) | Read | Edit | the redirect rules phase |
| Zone Settings | Read | Edit | `always_use_https` and Browser Integrity Check |
| Bot Management | Read | Edit | Bot Fight Mode |
| Account Analytics (account permission) | Read | not needed | `usage check` and `usage.check`: the GraphQL Analytics usage of each account |
| Billing (account permission) | Read | not needed | `usage.check`: the plan detection, which reads the subscriptions of each account. Without it, the read answers 403, the account keeps its stored plan, and the job sends a `plan reads fail` alert. |

The exact rulesets permission for a zone-level phase read is not yet checked against a live zone. If a read fails with a 403, the error names the phase; add the matching rulesets permission.

## Alerts

Flarealoy sends every alert through one channel, and sends each alert once: it records the dedupe key of each sent alert in the `core_alerts` table and skips a key it already holds. The `security.diff` job sends one alert when a zone enters drift, legacy or error, and one when the zone is back in sync. The first channel is [ntfy](https://ntfy.sh). Configure it with environment variables only:

| Variable | Value |
|----------|-------|
| `FLAREALOY_NTFY_TOPIC` | The ntfy topic. Setting it turns on the ntfy channel. On the public ntfy.sh server, anyone who knows the topic can read it, so pick a long random name. |
| `FLAREALOY_NTFY_URL` | The ntfy server. Default: `https://ntfy.sh`. |
| `FLAREALOY_NTFY_TOKEN` | An access token for a protected topic (optional). Flarealoy sends it as a Bearer token and never writes it to a file. |

The `usage.check` job sends the plan limit alerts and the plan alerts that [Usage metrics](#usage-metrics) lists.

Run `flarealoy test-alert` after `flarealoy init` to send one test message.

## The database file

Flarealoy reads and writes one SQLite file. `FLAREALOY_DB` names it. The Docker image sets `FLAREALOY_DB=/data/flarealoy.sqlite`. With no value, the file is `$XDG_DATA_HOME/flarealoy/flarealoy.sqlite`, or `~/.local/share/flarealoy/flarealoy.sqlite` when `XDG_DATA_HOME` is not set. A local file is for development and tests only; keep your real data in the one file on the server.

`FLAREWALL_DB` is gone: setting it stops every `flarealoy` command. `FLAREWALL_DATA` and `--data` are gone too: setting one of them stops every `flarealoy security` command.

The file holds your private data, so Flarealoy creates it with mode `0600` in a directory with mode `0700`. Keep it out of every git repo; this repo's `.gitignore` lists `*.sqlite`.

Flarealoy never copies, syncs, or uploads the file. Back it up with a Dokploy volume backup. `flarealoy export <file>` also writes a JSON text copy, and `flarealoy import <file>` rebuilds a database from it in a new, empty file.

## Roll back the usage module

The usage module adds the `usage_samples` table and the `schema_version.usage` key to the database. A flarealoy build without the usage module refuses a file that holds that key, with `the database schema is newer than this flarealoy; upgrade flarealoy`. So to go back to a build from before the usage module, deploying the previous image is not enough. Do one of these two steps:

1. Restore the Dokploy volume backup from before the deploy. This loses every write after the backup.
2. Or remove the usage data, then deploy the previous image. This keeps the security data and the accounts written after the deploy. The limit overrides stay in the accounts, and the previous build ignores them.

For step 2, stop the `flarealoy` service in Dokploy first, so no job writes during the change. Then run this on the server. It starts a one-off container from the stopped service's image with the same volume, and runs the SQL against `$FLAREALOY_DB` with `node:sqlite` in one transaction:

```sh
c=$(docker ps -aqf label=com.docker.compose.service=flarealoy)
docker run --rm -i --volumes-from "$c" "$(docker inspect -f '{{.Config.Image}}' "$c")" \
  node -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.env.FLAREALOY_DB); db.exec(require("node:fs").readFileSync(0, "utf8")); db.close();' <<'SQL'
BEGIN IMMEDIATE;
DROP TABLE IF EXISTS usage_samples;
DELETE FROM meta WHERE key = 'schema_version.usage';
COMMIT;
SQL
```

Node prints an `ExperimentalWarning` for `node:sqlite`; that is expected. Then deploy the previous image in Dokploy.

## Roll back the paid usage change

The paid usage change ([plan 0008](docs/plans/0008-plan-paid-usage-2026-12-05.md)) migrates the database to core schema version 6 and usage schema version 2:

- Core migration 6 adds six columns to `core_accounts`: `plan_source`, `detected_plan`, `period_start`, `period_end`, `plan_checked_at` and `plan_error`.
- Usage migration 2 adds the column `kind` (`day` or `period`) to `usage_samples`, and the job writes period samples and samples with `limit_value` 0 (no limit).

A build from before this change refuses the migrated file with `the database schema is newer than this flarealoy; upgrade flarealoy`, so deploying the previous image is not enough. The deploy of this change copies `/data/flarealoy.sqlite` first. To go back, do one of these two steps:

1. Restore that copy of `/data/flarealoy.sqlite`, or the Dokploy volume backup from before the deploy. This loses every write after the copy.
2. Or undo the two migrations with the SQL below, then deploy the previous image. This keeps the accounts, the security data and the day samples of free accounts written after the deploy.

For step 2, stop the `flarealoy` service in Dokploy first, so no job writes during the change. Then run this on the server. It uses the same one-off container as the usage module rollback above, and runs the SQL in one transaction:

```sh
c=$(docker ps -aqf label=com.docker.compose.service=flarealoy)
docker run --rm -i --volumes-from "$c" "$(docker inspect -f '{{.Config.Image}}' "$c")" \
  node -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.env.FLAREALOY_DB); db.exec(require("node:fs").readFileSync(0, "utf8")); db.close();' <<'SQL'
BEGIN IMMEDIATE;
ALTER TABLE core_accounts DROP COLUMN plan_source;
ALTER TABLE core_accounts DROP COLUMN detected_plan;
ALTER TABLE core_accounts DROP COLUMN period_start;
ALTER TABLE core_accounts DROP COLUMN period_end;
ALTER TABLE core_accounts DROP COLUMN plan_checked_at;
ALTER TABLE core_accounts DROP COLUMN plan_error;
DELETE FROM usage_samples WHERE kind = 'period' OR limit_value = 0;
ALTER TABLE usage_samples DROP COLUMN kind;
UPDATE meta SET value = '5' WHERE key = 'schema_version.core';
UPDATE meta SET value = '1' WHERE key = 'schema_version.usage';
COMMIT;
SQL
```

The SQL drops the six `core_accounts` columns, deletes the period samples and the samples with no limit, drops `usage_samples.kind`, and sets `schema_version.core` back to 5 and `schema_version.usage` back to 1. The usage part is the same as `USAGE_PERIOD_ROLLBACK_SQL` in `src/modules/usage/core/store-sql.ts`. Each account keeps its `plan` column, so an account that detection set to `paid` stays `paid`, and the previous build checks a paid account only for the metrics with a limit override. Then deploy the previous image in Dokploy.

## What the baseline covers

- Block requests to non-standard edge ports.
- Block scanner probes such as `.env`, `/.git`, and `phpinfo`, with exceptions for API hosts and WordPress hosts.
- Challenge traffic from hosting networks, by ASN.
- Challenge traffic from outside one country (optional per zone, off by default).
- A rate limit per IP.
- Redirect rules for HTTP to HTTPS and for www or non-www.
- `always_use_https`, Browser Integrity Check, and Bot Fight Mode where the zone's hosts allow it.

Flarealoy owns only the rules it creates. Each one carries a `ref` that starts with `flarewall_`, the prefix from before the rename, kept so that live rules stay owned. A rule you made by hand in the dashboard stays in place, and `diff` lists it as unowned instead of as drift.

## Your data stays out of this repo

This repo holds code and a generic default baseline. Your accounts, zone inventory, host roles, origin IPs, backups, and drift history live in the database file, outside every repo. See [the database file](#the-database-file).

## Plans

- [docs/plans/0001-plan-flarewall-2026-10-21.md](docs/plans/0001-plan-flarewall-2026-10-21.md): the security baseline tool.
- [docs/plans/0002-plan-flarewall-tui-2026-10-21.md](docs/plans/0002-plan-flarewall-tui-2026-10-21.md): the TUI.
- [docs/plans/0003-plan-d1-data-store-2026-10-21.md](docs/plans/0003-plan-d1-data-store-2026-10-21.md): the SQLite data store.
- [docs/plans/0004-plan-flarealoy-migration-2026-11-25.md](docs/plans/0004-plan-flarealoy-migration-2026-11-25.md): the move from flarewall to Flarealoy, the server and the alerts.
- [docs/plans/0005-plan-usage-module-2026-12-01.md](docs/plans/0005-plan-usage-module-2026-12-01.md): the usage module and its plan limit alerts.
- [docs/plans/0006-plan-web-monitor-2026-12-01.md](docs/plans/0006-plan-web-monitor-2026-12-01.md): the web monitor page.
- [docs/plans/0007-plan-web-monitor-redesign-2026-12-01.md](docs/plans/0007-plan-web-monitor-redesign-2026-12-01.md): the web monitor redesign.
- [docs/plans/0008-plan-paid-usage-2026-12-05.md](docs/plans/0008-plan-paid-usage-2026-12-05.md): the plan detection and the Workers Paid, D1, Durable Objects and Queues usage.

## Stack

TypeScript on Node 22.13 or later, `node:sqlite` for the data store, the official [`cloudflare`](https://github.com/cloudflare/cloudflare-typescript) SDK, Zod for the baseline and inventory schemas, and [Ink](https://github.com/vadimdemedes/ink) for the terminal UI.
