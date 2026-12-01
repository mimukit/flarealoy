// The HTML of the web monitor pages from the overview document (src/core/overview.ts). The server
// renders the first page with it (src/node/page.ts), and the browser (app.js) renders each poll
// with the same code, so both always agree. Plain JavaScript with no import, so the browser loads
// it as is: no bundler and no build step. Every value goes through escapeHtml. The output has no
// script, no style attribute and no event handler, because the CSP forbids them. The charts are
// empty <div class="chart"> elements that app.js fills.
//
// Every page shares one shell: the header (renderHeader) and one <main> whose body comes from the
// render function of its page type (renderOverviewPage, renderAccountPage, renderServicePage and
// renderNotFoundPage). renderPageBody picks the function for a page view.

/** @param {unknown} value */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** 61200 -> "61,200", the same in every locale. */
export function formatNumber(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * An ISO time as "HH:MM UTC" when it is on the day of `today` (an ISO time too), else as
 * "YYYY-MM-DD HH:MM UTC".
 */
export function formatTime(iso, today) {
  const time = `${iso.slice(11, 16)} UTC`;
  return iso.slice(0, 10) === today.slice(0, 10) ? time : `${iso.slice(0, 10)} ${time}`;
}

/** 34080 -> "9h 28m". */
export function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The text of the "Updated" line in the header. */
export function updatedText(overview) {
  return `Updated ${formatTime(overview.generatedAt, overview.generatedAt)}`;
}

const USAGE_LABELS = { ok: 'OK', warn: 'Near limit', over: 'Over limit', none: 'No limit' };
/** The color class of each zone state: green, yellow, red, or grey for no verdict. */
const ZONE_TONES = { 'in sync': 'ok', drift: 'warn', legacy: 'warn', error: 'over', 'not managed': 'none', 'never checked': 'none' };
const ZONE_LABELS = { 'in sync': 'In sync', drift: 'Drift', legacy: 'Legacy', error: 'Error', 'not managed': 'Not managed', 'never checked': 'Never checked' };
const SEVERITY_TONES = { info: 'ok', warning: 'warn', critical: 'over' };

function badge(tone, text) {
  return `<span class="badge tone-${tone}">${escapeHtml(text)}</span>`;
}

const DASHBOARD = 'https://dash.cloudflare.com/';

const EXTERNAL_ICON =
  '<svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M9 2h5v5M14 2 7 9M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function empty(text) {
  return `<p class="empty">${escapeHtml(text)}</p>`;
}

// USAGE_LABELS, ZONE_LABELS, SEVERITY_TONES, DASHBOARD, EXTERNAL_ICON and runButton have no user on
// the overview: the zones, jobs and alerts tables of the account and service pages use them.

/** The Run now button of a job the service runs; app.js sends POST /api/run on a click. */
function runButton(name) {
  return `<button class="button button-small" type="button" data-run-job="${escapeHtml(name)}" aria-label="Run ${escapeHtml(name)} now">Run now</button>`;
}

// The overview page

/** A 16px inline icon for a table header or an input, drawn with the text color. */
function icon(paths) {
  return `<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}

const ICONS = {
  account: icon('<path d="M8 1.5 14.5 5 8 8.5 1.5 5Z"/><path d="M1.5 8 8 11.5 14.5 8M1.5 11 8 14.5 14.5 11"/>'),
  plan: icon('<path d="M1.5 2.5v5l7 7 6-6-7-7h-5Z"/><circle cx="5" cy="5" r="1"/>'),
  bolt: icon('<path d="M9 1.5 3 9h5l-1 5.5L13 7H8Z"/>'),
  workers: icon('<circle cx="6" cy="5" r="2.5"/><path d="M1.5 14c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M10.5 2.6a2.5 2.5 0 0 1 0 4.8M12 9.8c1.5.6 2.5 2.1 2.5 4.2"/>'),
  store: icon('<ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-9M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/>'),
  security: icon('<path d="M8 1.5 2.5 3.5v4c0 3.3 2.3 6 5.5 7 3.2-1 5.5-3.7 5.5-7v-4Z"/><path d="m5.5 8 1.8 1.8L10.5 6.5"/>'),
  resets: icon('<path d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 1.5V4.5H10.5"/>'),
  until: icon('<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/>'),
  sort: icon('<path d="M5 2.5v11M2.5 11 5 13.5 7.5 11M11 13.5v-11M8.5 5 11 2.5 13.5 5"/>'),
  search: icon('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>'),
};

/**
 * The metric columns of the Accounts table: the metric IDs of METRICS
 * (src/modules/usage/core/limits.ts) in table order, with a short name and an icon. render.js has
 * no import, so the list is a copy; test/core/page.test.ts checks it against METRICS.
 */
export const OVERVIEW_METRICS = [
  { metric: 'hyperdrive.queries', name: 'Hyperdrive', icon: 'bolt' },
  { metric: 'workers.requests', name: 'Workers', icon: 'workers' },
  { metric: 'kv.reads', name: 'KV reads', icon: 'store' },
  { metric: 'kv.writes', name: 'KV writes', icon: 'store' },
  { metric: 'kv.deletes', name: 'KV deletes', icon: 'store' },
  { metric: 'kv.lists', name: 'KV lists', icon: 'store' },
];

/** The rank of each tone for the row state dot: the highest rank of an account wins. */
const TONE_RANK = { none: 0, ok: 1, warn: 2, over: 3 };
/** The text next to the row state dot, for a screen reader. */
const ROW_STATE_TEXT = { none: 'no data', ok: 'all ok', warn: 'needs attention', over: 'error or over a limit' };

/**
 * The state of an account row: the worst of its usage metrics and its zones. A metric with old
 * data counts as no data, because old data turns grey whatever its percent.
 */
export function accountRowState(account, zones) {
  const tones = [...account.metrics.map((metric) => (metric.stale ? 'none' : metric.state)), ...zones.map((zone) => ZONE_TONES[zone.state] ?? 'none')];
  return tones.reduce((worst, tone) => (TONE_RANK[tone] > TONE_RANK[worst] ? tone : worst), 'none');
}

/** The zones of an account, by the account ID of each zone. */
function zonesOf(overview, account) {
  return overview.security.zones.filter((zone) => zone.accountId === account.accountId);
}

/** A table header cell: an icon and a name, and with a sort type a button that sorts by it. */
function headerCell(name, iconName, sortType) {
  const label = `${ICONS[iconName]}<span>${escapeHtml(name)}</span>`;
  if (sortType === undefined) return `<th scope="col">${label}</th>`;
  return `<th scope="col" data-sort-type="${sortType}"><button class="sort-button" type="button">${label}${ICONS.sort}<span class="visually-hidden">, sort</span></button></th>`;
}

function metricCell(account, column) {
  const metric = account.metrics.find((item) => item.metric === column.metric);
  if (metric === undefined || metric.limit === null || metric.percent === null) return '<td data-sort="-1"><span class="muted">no limit</span></td>';
  if (metric.sampledAt === null) return '<td data-sort="-1"><span class="muted">no data</span></td>';
  const tone = metric.stale ? 'old' : metric.state;
  const old = metric.stale ? '<span class="visually-hidden"> (old data)</span>' : '';
  const label = `${metric.label}: ${metric.percent}% of the limit${metric.stale ? ', old data' : ''}`;
  return `<td class="meter-cell" data-sort="${metric.percent}"><span class="meter-value${metric.stale ? ' muted' : ''}">${metric.percent}%${old}</span><progress class="meter tone-${tone}" max="100" value="${Math.min(metric.percent, 100)}" aria-label="${escapeHtml(label)}">${metric.percent}%</progress></td>`;
}

/** The zone states that need action, with the color of their badge, in badge order. */
const ACTION_STATES = [
  ['drift', 'warn'],
  ['legacy', 'warn'],
  ['error', 'over'],
];

function securityCell(zones) {
  if (zones.length === 0) return '<td data-sort="-1"><span class="muted">no zones</span></td>';
  const count = (state) => zones.filter((zone) => zone.state === state).length;
  const badges = ACTION_STATES.filter(([state]) => count(state) > 0).map(([state, tone]) => badge(tone, `${count(state)} ${state}`));
  let rest = '';
  if (badges.length === 0) {
    // No zone needs action: "all in sync", then the count of the zones with no verdict yet, so the
    // cell never hides them.
    const unknown = [['never checked', 'not checked'], ['not managed', 'not managed']].filter(([state]) => count(state) > 0).map(([state, text]) => `${count(state)} ${text}`);
    rest = `<span class="muted">${escapeHtml(['all in sync', ...unknown].join(' · '))}</span>`;
  }
  // Sort key: errors first, then drift and legacy zones.
  const key = count('error') * 1000 + count('drift') + count('legacy');
  return `<td data-sort="${key}"><span class="security">${escapeHtml(plural(zones.length, 'zone', 'zones'))}${badges.join('')}${rest}</span></td>`;
}

/** Whole seconds from the overview time to the next 00:00 UTC, when the daily limits reset. */
function resetsInSeconds(overview) {
  const now = Date.parse(overview.generatedAt);
  const midnight = Date.parse(`${overview.generatedAt.slice(0, 10)}T00:00:00Z`);
  return Math.ceil((midnight + 86_400_000 - now) / 1000);
}

/** The newest data time of the metrics of an account, or null with no sample. */
function dataUntil(account) {
  return account.metrics.reduce((newest, metric) => (metric.dataUntil !== null && (newest === null || metric.dataUntil > newest) ? metric.dataUntil : newest), null);
}

function accountRow(overview, account, index) {
  const zones = zonesOf(overview, account);
  const state = accountRowState(account, zones);
  const plan = account.plan === 'paid' ? 'Paid' : 'Free';
  const until = dataUntil(account);
  const href = `/account/${encodeURIComponent(account.accountId)}`;
  const name = `<a class="account-link" href="${escapeHtml(href)}">${dot(state)}<span class="account-name">${escapeHtml(account.label)}</span><span class="visually-hidden"> (${ROW_STATE_TEXT[state]})</span></a>`;
  return `<tr data-index="${index}" data-filter="${escapeHtml(`${account.label} ${plan}`.toLowerCase())}">
<td data-sort="${escapeHtml(account.label)}">${name}</td>
<td>${plan}</td>
${OVERVIEW_METRICS.map((column) => metricCell(account, column)).join('\n')}
${securityCell(zones)}
<td class="nowrap">${formatDuration(resetsInSeconds(overview))}</td>
<td class="nowrap">${until === null ? '<span class="muted">—</span>' : escapeHtml(formatTime(until, overview.generatedAt))}</td>
</tr>`;
}

function accountsTable(overview) {
  const accounts = overview.usage.accounts;
  const head = [
    headerCell('Account', 'account', 'text'),
    headerCell('Plan', 'plan'),
    ...OVERVIEW_METRICS.map((column) => headerCell(column.name, column.icon, 'number')),
    headerCell('Security', 'security', 'number'),
    headerCell('Resets in', 'resets'),
    headerCell('Data until', 'until'),
  ];
  return `<div class="table-wrap">
<table class="table accounts-table" id="accounts-table" aria-labelledby="accounts-title">
<thead><tr>
${head.join('\n')}
</tr></thead>
<tbody>
${accounts.map((account, index) => accountRow(overview, account, index)).join('\n')}
</tbody>
<tfoot id="accounts-no-match" hidden><tr><td class="empty" colspan="${head.length}">No account matches the filter.</td></tr></tfoot>
</table>
</div>`;
}

/** The overview page (`/`): one Accounts panel with a filter box and the Accounts table. */
export function renderOverviewPage(overview) {
  const accounts = overview.usage.accounts;
  const ids = new Set(accounts.map((account) => account.accountId));
  const loose = overview.security.zones.filter((zone) => zone.accountId === null || !ids.has(zone.accountId)).length;
  const note = loose === 0 ? '' : `\n<p class="empty table-note">${escapeHtml(`${plural(loose, 'zone is', 'zones are')} not shown: no account in this table has ${loose === 1 ? 'its' : 'their'} account ID.`)}</p>`;
  const filter =
    accounts.length === 0
      ? ''
      : `\n<label class="filter">${ICONS.search}<span class="visually-hidden">Filter the accounts</span><input id="accounts-filter" type="search" placeholder="Filter…" autocomplete="off" spellcheck="false"></label>`;
  const body = accounts.length === 0 ? empty('No accounts yet: run flarealoy account add.') : accountsTable(overview);
  return `<section class="panel" aria-labelledby="accounts-title">
<div class="panel-head"><h2 id="accounts-title" class="panel-title">Accounts</h2>${filter}</div>
${body}${note}
</section>`;
}

// The shell

const MOON_ICON =
  '<svg class="icon icon-moon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M13.5 9.6A5.5 5.5 0 0 1 6.4 2.5a5.5 5.5 0 1 0 7.1 7.1Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const SUN_ICON =
  '<svg class="icon icon-sun" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const LOGOUT_ICON =
  '<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 11 13.5 8l-3-3M13.5 8H6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function dot(tone) {
  return `<span class="dot tone-${tone}" aria-hidden="true"></span>`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The state of the service from the last run of each job: `ok` when every last run is ok, `over`
 * when one failed, `none` when no job has run yet. The tone names are the CSS tone classes.
 */
export function serviceState(overview) {
  const jobs = overview.service.jobs;
  if (jobs.length === 0) return 'none';
  return jobs.some((job) => job.status !== 'ok') ? 'over' : 'ok';
}

/** The state of the service in words, for the status item and the service page. */
export function serviceStateText(overview) {
  const jobs = overview.service.jobs;
  if (jobs.length === 0) return 'no job has run yet';
  const failed = jobs.filter((job) => job.status !== 'ok').length;
  return failed === 0 ? 'all jobs ok' : `${plural(failed, 'job', 'jobs')} failed`;
}

/** The service status item of the header: a dot and the word "Service", which links to /service. */
export function renderServiceStatus(overview) {
  const text = serviceStateText(overview);
  return `<a id="service-status" class="service-status" href="/service" title="Service: ${escapeHtml(text)}">${dot(serviceState(overview))}<span>Service</span><span class="visually-hidden">: ${escapeHtml(text)}</span></a>`;
}

/** The inner HTML of <header class="top">, the same on every page. */
export function renderHeader(overview) {
  return `<div class="top-inner">
<a class="brand" href="/">flarealoy</a>
<span class="top-rule" aria-hidden="true"></span>
<span id="updated" class="updated">${escapeHtml(updatedText(overview))}</span>
<span id="poll-status" class="poll-status" role="status"></span>
<span class="top-actions">
${renderServiceStatus(overview)}
<span class="top-rule" aria-hidden="true"></span>
<button id="theme-toggle" class="icon-button" type="button" aria-label="Switch the theme">
${MOON_ICON}
${SUN_ICON}
</button>
<span class="top-rule" aria-hidden="true"></span>
<form method="post" action="/logout"><button class="button" type="submit">${LOGOUT_ICON}<span>Log out</span></button></form>
</span>
</div>`;
}

/** The account of an ID, from the usage section, or undefined. */
export function findAccount(overview, accountId) {
  return overview.usage.accounts.find((account) => account.accountId === accountId);
}

/** The text of <title> for a page view. */
export function pageTitle(overview, view) {
  if (view.page === 'account') {
    const account = findAccount(overview, view.accountId);
    return account === undefined ? 'Not found · flarealoy' : `${account.label} · flarealoy`;
  }
  if (view.page === 'service') return 'Service · flarealoy';
  if (view.page === 'not-found') return 'Not found · flarealoy';
  return 'flarealoy';
}

/** The header panel of a detail page: the item name and a meta line of facts. */
function pageHead(title, facts) {
  const meta = facts.length === 0 ? '' : `\n<p class="meta">${facts.map((fact) => `<span class="meta-item">${fact}</span>`).join('')}</p>`;
  return `<section class="panel page-head" aria-labelledby="page-title">
<h1 id="page-title" class="page-title">${escapeHtml(title)}</h1>${meta}
</section>`;
}

function planText(plan) {
  return `${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
}

/** The account page (`/account/<accountId>`). An unknown ID gives the not-found page. */
export function renderAccountPage(overview, accountId) {
  const account = findAccount(overview, accountId);
  if (account === undefined) return renderNotFoundPage(overview);
  const zones = overview.security.zones.filter((zone) => zone.accountId === account.accountId).length;
  return pageHead(account.label, [escapeHtml(planText(account.plan)), escapeHtml(plural(zones, 'zone', 'zones'))]);
}

/** The service page (`/service`). */
export function renderServicePage(overview) {
  const jobs = overview.service.jobs;
  const facts = [`${dot(serviceState(overview))}${escapeHtml(serviceStateText(overview))}`, escapeHtml(plural(jobs.length, 'job', 'jobs'))];
  const last = jobs.reduce((latest, job) => (latest === null || job.finishedAt > latest ? job.finishedAt : latest), null);
  if (last !== null) facts.push(`Last run ${escapeHtml(formatTime(last, overview.generatedAt))}`);
  return pageHead('Service', facts);
}

/** The page of a path or an account that does not exist, in the same shell. */
export function renderNotFoundPage(_overview) {
  return `<section class="panel page-head" aria-labelledby="page-title">
<h1 id="page-title" class="page-title">Page not found</h1>
<p class="empty">No page or account has this address. <a href="/">Go to the overview</a></p>
</section>`;
}

/** The inner HTML of <main id="page"> for a page view. */
export function renderPageBody(overview, view) {
  if (view.page === 'account') return renderAccountPage(overview, view.accountId);
  if (view.page === 'service') return renderServicePage(overview);
  if (view.page === 'not-found') return renderNotFoundPage(overview);
  return renderOverviewPage(overview);
}
