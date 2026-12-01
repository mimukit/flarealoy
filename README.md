# Flarealoy

Flarealoy manages and monitors Cloudflare accounts. It has one command, `flarealoy`, with modules:

- The `security` module keeps a set of Cloudflare zones on one security baseline. You write the rules once in a baseline. Flarealoy applies them to each zone, checks every zone for drift on a schedule, sends an alert when a zone drifts, and shows the state of all zones on one screen. Every edit to the baseline or a zone inventory is a revision you can list, diff and roll back.
- The `usage` module alerts before an account reaches a Cloudflare plan limit. It reads the daily usage of each account (Hyperdrive queries, Workers requests, and KV reads, writes, deletes and lists) and compares it with the Free plan limit, or with a limit you set for the account. See [Usage metrics](#usage-metrics) for the limits. `flarealoy usage check` prints the usage now.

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
| `FLAREALOY_USAGE_CHECK_INTERVAL` | `usage.check`: reads the usage of every account with its read token, stores one sample per metric, and sends the plan limit alerts | `15m` |

Two more variables change `usage.check`. Set them in Dokploy too.

| Variable | What it does | Default |
|----------|--------------|---------|
| `FLAREALOY_USAGE_RETENTION` | `usage.check` deletes the usage samples older than this age in each run, such as `30d`. `off` is not valid. | `90d` |
| `FLAREALOY_USAGE_HEARTBEAT_URL` | A push monitor URL, such as an Uptime Kuma or Gatus push URL. After each `usage.check` run without failures, the job sends a GET to it, so the monitor alerts you when the pushes stop. The URL holds a secret token: flarealoy names only its host in errors. | none |

## The web monitor

`flarealoy run` also serves a web monitor with three kinds of pages. Every page has the same header: the brand (a link to the overview), the time of the data, the service status item, the theme toggle and `Log out`. Each page asks the server for new data every 60 seconds. Open the pages only from your tailnet, the same way you open the Dokploy panel.

The overview (`/`) has one Accounts table with one row per account. Each row shows the plan, a meter with the percent of the daily limit for each usage metric (or `no limit`), a Security cell with the zone count and a badge for each zone state that needs action (drift, legacy, error), the time until the limits reset and the time of the newest data. The dot before the account name shows the worst state of the row. The filter box above the table filters the rows by text, and a click on a column header sorts the table. A click on an account opens its page.

The account page (`/account/<account ID>`) has a header with the account state, the plan, the zone count, the reset time and the data time, and three tabs. The Usage tab has one chart for each usage metric, with the limit as a line; the range picker shows today by hour or the highest total of each of the last 7, 30 or 90 days. The Zones tab lists the zones of the account with their check state, the change count, the time of the last check and a link to the zone in the Cloudflare dashboard. The Alerts tab lists the sent alerts of the account.

The service page (`/service`) opens from the service status item in the header. That item has a green dot when the last run of every job is ok, a red dot when one failed, and a grey dot when no job has run. The page has a Jobs table (the job, its schedule such as `every 15 min` or `daily`, the state of its last run, the time of that run and its error) and a table of the last 20 sent alerts, newest first.

Each job row on the service page has a Run now button. It runs that job at once in the service, as `flarealoy job run <name>` does, and the page shows the new data when the run ends. The button never writes to Cloudflare: `usage.check` and `security.diff` only read, store their results in the database and send their alerts. A click while the job already runs waits for that run, so a job never runs twice at the same time. `security apply --write` and `security restore --write` stay CLI only.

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
| `flarealoy account add <account-id> --label <text> --plan free\|paid [--token-env <NAME>]` | Adds a Cloudflare account. `--token-env` names the variable that holds the read token of this account; see [Tokens](#tokens). |
| `flarealoy account list` | Prints one line per account: ID, plan, token variable and label, then `limits <metric>=<n>` when the account has limit overrides. |
| `flarealoy account set <account-id> [--label <text>] [--plan free\|paid] [--token-env <NAME>] [--limit <metric>=<n\|default>]...` | Changes an account. `--token-env CLOUDFLARE_API_TOKEN` goes back to the default. `--limit hyperdrive.queries=200000` sets the daily limit of one usage metric for this account, and `--limit hyperdrive.queries=default` goes back to the plan limit. Repeat `--limit` for more metrics. A paid account has usage limits only for the metrics you set. |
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
| `flarealoy usage check [<account-id>]` | Reads today's usage (UTC) of every account, or of one, with the account's read token, and prints one table: account label, metric, used, limit, percent, the total projected at 00:00 UTC from the rate of the last 60 minutes, and the time to the reset. A paid account without limit overrides shows `paid plan, no limits`. A failed read prints the account and the error on stderr, and the other accounts still print. |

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

The `usage` module reads these metrics in one GraphQL request for each account. Every limit is a daily Free plan limit that resets at 00:00 UTC. The limits were checked against the Cloudflare docs on 2026-12-01. Use the metric ID in `flarealoy account set --limit`.

| Metric ID | Metric | Free plan limit per day | Source |
|-----------|--------|-------------------------|--------|
| `hyperdrive.queries` | Hyperdrive queries | 100,000 | [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/) |
| `workers.requests` | Workers requests | 100,000 | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| `kv.reads` | KV reads | 100,000 | [KV limits](https://developers.cloudflare.com/kv/platform/limits/) |
| `kv.writes` | KV writes | 1,000 | [KV limits](https://developers.cloudflare.com/kv/platform/limits/) |
| `kv.deletes` | KV deletes | 1,000 | [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| `kv.lists` | KV lists | 1,000 | [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |

## Exit codes

| Command | 0 | 1 | 2 |
|---------|---|---|---|
| `security status`, `security diff` | every zone in sync or not managed | a zone has drift or legacy rules | an error, such as an API failure or a bad data file |
| `security apply`, `security restore` | every zone succeeded or was declined | not used | a zone failed (limit, API error, read-back mismatch), a missing token, or a usage error |
| `test-alert` | the channel accepted the message | the delivery failed | no channel is configured, the database is missing, or a usage error |
| `usage check` | every read worked | a read failed, such as a GraphQL error or a missing token | the database is missing, an unknown account ID, or a usage error |
| `security tui` | quit, and no write failed | not used | a write failed, or stdin is not a terminal |
| every other command | done | not used | an error, a refusal, or a usage error |

## Tokens

Flarealoy reads Cloudflare API tokens from environment variables only, and never writes a token to a file. A `wrangler` or `cf` login will not work, since those OAuth scopes have no access to WAF rules, zone settings, or Bot Management.

| Variable | Used by |
|----------|---------|
| `CLOUDFLARE_API_TOKEN` | The read token: `security add`, `status`, `diff`, the dry runs of `apply` and `restore`, the TUI, the `security.diff` job, and `usage check`. When only `CLOUDFLARE_WRITE_TOKEN` is set, reads use that one. |
| `CLOUDFLARE_WRITE_TOKEN` | The write token: `security apply --write`, `security restore --write`, and the TUI write keys. Without it they refuse, for example with `security apply --write needs CLOUDFLARE_WRITE_TOKEN`. |
| The variable an account names with `--token-env` | The read token for that account, when the main read token cannot see it. Flarealoy stores the variable name, never the token. `usage check` reads it for that account. The security commands and the `security.diff` job use `CLOUDFLARE_API_TOKEN`. On the server, the variable also reaches the container only when you add it to the compose `environment:` block. |

On the server, set both tokens as environment values in Dokploy. Make each one a user token scoped to the zones you manage:

| Permission | Read token | Write token | Used by |
|------------|------------|-------------|---------|
| Zone Read | yes | yes | every zone command: the zone list and plan |
| DNS Read | yes | yes | `add` (proxied hostnames), and every check, which renders the rules from the zone's DNS records |
| Zone WAF | Read | Edit | the custom rules and rate limiting rule phases |
| Single Redirect (Dynamic URL Redirects) | Read | Edit | the redirect rules phase |
| Zone Settings | Read | Edit | `always_use_https` and Browser Integrity Check |
| Bot Management | Read | Edit | Bot Fight Mode |
| Account Analytics (account permission) | Read | not needed | `usage check`: the GraphQL Analytics usage of each account |

The exact rulesets permission for a zone-level phase read is not yet checked against a live zone. If a read fails with a 403, the error names the phase; add the matching rulesets permission.

## Alerts

Flarealoy sends every alert through one channel, and sends each alert once: it records the dedupe key of each sent alert in the `core_alerts` table and skips a key it already holds. The `security.diff` job sends one alert when a zone enters drift, legacy or error, and one when the zone is back in sync. The first channel is [ntfy](https://ntfy.sh). Configure it with environment variables only:

| Variable | Value |
|----------|-------|
| `FLAREALOY_NTFY_TOPIC` | The ntfy topic. Setting it turns on the ntfy channel. On the public ntfy.sh server, anyone who knows the topic can read it, so pick a long random name. |
| `FLAREALOY_NTFY_URL` | The ntfy server. Default: `https://ntfy.sh`. |
| `FLAREALOY_NTFY_TOKEN` | An access token for a protected topic (optional). Flarealoy sends it as a Bearer token and never writes it to a file. |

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

## Stack

TypeScript on Node 22.13 or later, `node:sqlite` for the data store, the official [`cloudflare`](https://github.com/cloudflare/cloudflare-typescript) SDK, Zod for the baseline and inventory schemas, and [Ink](https://github.com/vadimdemedes/ink) for the terminal UI.
