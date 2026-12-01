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

const OLD_DATA = '<span class="badge tone-old">old data</span>';

const EXTERNAL_ICON =
  '<svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M9 2h5v5M14 2 7 9M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function empty(text) {
  return `<p class="empty">${escapeHtml(text)}</p>`;
}

function metricBlock(metric, a, m, now, cardStale) {
  // A metric usage.check has never read gets one short line, so it does not crowd the card.
  if (metric.sampledAt === null) {
    const limit = metric.limit === null ? 'no limit' : `limit ${formatNumber(metric.limit)}`;
    return `<p class="metric metric-nodata is-stale"><span class="metric-name">${escapeHtml(metric.label)}</span> <span class="muted">${limit}, no data yet</span></p>`;
  }
  const tone = metric.stale ? 'old' : metric.state;
  const counts =
    metric.limit === null
      ? `${formatNumber(metric.used)} <span class="muted">(no limit)</span>`
      : `${formatNumber(metric.used)} / ${formatNumber(metric.limit)} <span class="muted">(${metric.percent}%)</span>`;
  const hasSeries = metric.today.points.length > 0 || metric.lastDays.length > 0;
  const chart = hasSeries
    ? `<div class="chart chart-today" data-chart="today" data-account="${a}" data-metric="${m}" role="img" aria-label="${escapeHtml(metric.label)}: today, the last 7 days and the limit, by hour UTC"></div>`
    : `<p class="chart-empty">No samples today or in the last 7 days.</p>`;
  const bar =
    metric.limit === null
      ? ''
      : `<div class="bar-row"><progress class="bar tone-${tone}" max="100" value="${Math.min(metric.percent, 100)}" aria-label="${escapeHtml(metric.label)}: ${metric.percent}% of the limit">${metric.percent}%</progress><span class="bar-value">${metric.percent}%</span></div>`;
  const until = metric.dataUntil === null ? 'no data yet' : `data until ${formatTime(metric.dataUntil, now)}`;
  return `<div class="metric tone-${tone}${metric.stale ? ' is-stale' : ''}">
<div class="metric-head"><h4 class="metric-name">${escapeHtml(metric.label)}</h4>${badge(tone, USAGE_LABELS[metric.state])}${metric.stale && !cardStale ? OLD_DATA : ''}</div>
<p class="metric-count">${counts}</p>
${chart}
${bar}<p class="data-until muted">${until}</p>
</div>`;
}

function accountCard(account, a, now) {
  const metrics = account.metrics;
  const stale = metrics.length > 0 && metrics.every((metric) => metric.stale);
  const resets = metrics.length > 0 ? `<p class="resets muted">resets in <strong>${formatDuration(metrics[0].resetsInSeconds)}</strong></p>` : '';
  const body =
    metrics.length === 0
      ? empty(`No limits to watch: the ${account.plan} plan has no limit and no override.`)
      : metrics.map((metric, m) => metricBlock(metric, a, m, now, stale)).join('\n');
  return `<article class="card tone-${stale ? 'old' : account.state}${stale ? ' is-stale' : ''}">
<header class="card-head"><h3 class="card-title">${escapeHtml(account.label)}</h3>${badge(stale ? 'old' : account.state, USAGE_LABELS[account.state])}${stale ? OLD_DATA : ''}${resets}</header>
${body}
</article>`;
}

function usageSection(overview) {
  const accounts = overview.usage.accounts;
  const body =
    accounts.length === 0
      ? empty('No usage data yet: no account is set up, so usage.check has nothing to read.')
      : `<div class="cards">\n${accounts.map((account, a) => accountCard(account, a, overview.generatedAt)).join('\n')}\n</div>`;
  return `<section class="section" aria-labelledby="usage-title">
<h2 id="usage-title">Usage</h2>
${body}
</section>`;
}

function historySection(overview) {
  const figures = [];
  overview.usage.accounts.forEach((account, a) => {
    account.metrics.forEach((metric, m) => {
      if (metric.daily.length === 0) return;
      figures.push(`<figure class="history">
<figcaption>${escapeHtml(account.label)}: ${escapeHtml(metric.label)}</figcaption>
<div class="chart chart-daily" data-chart="daily" data-account="${a}" data-metric="${m}" role="img" aria-label="${escapeHtml(account.label)}, ${escapeHtml(metric.label)}: the highest total of each of the last 90 days"></div>
</figure>`);
    });
  });
  const body = figures.length === 0 ? empty('No history yet: usage.check has not stored a day.') : `<div class="history-grid">\n${figures.join('\n')}\n</div>`;
  return `<section class="panel" aria-labelledby="history-title">
<h2 id="history-title">Daily highest total (90 days)</h2>
${body}
</section>`;
}

function zoneRow(zone, now) {
  const tone = ZONE_TONES[zone.state] ?? 'none';
  // Only a dashboard URL becomes a link, so no other scheme can reach an href.
  const name = zone.url === null || !zone.url.startsWith(DASHBOARD) ? `<span class="zone-name">${escapeHtml(zone.name)}</span>` : `<a href="${escapeHtml(zone.url)}" target="_blank" rel="noopener noreferrer"><span class="zone-name">${escapeHtml(zone.name)}</span>${EXTERNAL_ICON}<span class="visually-hidden"> (opens the Cloudflare dashboard in a new tab)</span></a>`;
  const checked = zone.checkedAt === null ? 'not checked yet' : `checked ${formatTime(zone.checkedAt, now)}`;
  const changes = zone.changes !== null && zone.changes > 0 ? ` <span class="muted">${zone.changes} ${zone.changes === 1 ? 'change' : 'changes'}</span>` : '';
  const error = zone.error === null ? '' : `\n<p class="row-error">${escapeHtml(zone.error)}</p>`;
  const account = zone.account === null ? '' : `<span class="muted row-sub">${escapeHtml(zone.account)}</span>`;
  return `<li class="row">
<div class="row-main">${name}${account}</div>${badge(tone, ZONE_LABELS[zone.state] ?? zone.state)}${changes}<span class="row-time muted">${checked}</span>${error}
</li>`;
}

function zonesSection(overview) {
  const zones = overview.security.zones;
  const body = zones.length === 0 ? empty('No zones yet: no zone is managed.') : `<ul class="rows">\n${zones.map((zone) => zoneRow(zone, overview.generatedAt)).join('\n')}\n</ul>`;
  return `<section class="panel" aria-labelledby="zones-title">
<h2 id="zones-title">Zones (Security)</h2>
${body}
</section>`;
}

/** The Run now button of a job the service runs; app.js sends POST /api/run on a click. */
function runButton(name) {
  return `<button class="button button-small" type="button" data-run-job="${escapeHtml(name)}" aria-label="Run ${escapeHtml(name)} now">Run now</button>`;
}

function jobRow(job, now, runnable) {
  const ok = job.status === 'ok';
  const error = job.error === null ? '' : `\n<p class="row-error">${escapeHtml(job.error)}</p>`;
  const button = runnable.includes(job.job) ? runButton(job.job) : '';
  return `<li class="row">
<div class="row-main"><span class="job-name">${escapeHtml(job.job)}</span></div>${badge(ok ? 'ok' : 'over', ok ? 'ok' : 'failed')}<span class="row-time muted">${formatTime(job.finishedAt, now)}</span>${button}${error}
</li>`;
}

function serviceSection(overview) {
  const jobs = overview.service.jobs;
  const runnable = overview.service.runnable ?? [];
  const body = jobs.length === 0 ? empty('No job has run yet.') : `<ul class="rows">\n${jobs.map((job) => jobRow(job, overview.generatedAt, runnable)).join('\n')}\n</ul>`;
  return `<section class="panel" aria-labelledby="service-title">
<h2 id="service-title">Service</h2>
${body}
</section>`;
}

function alertsSection(overview) {
  const alerts = overview.service.alerts;
  const rows = alerts.map(
    (alert) => `<li class="row alert-row"><span class="row-time muted">${formatTime(alert.sentAt, overview.generatedAt)}</span>${badge(SEVERITY_TONES[alert.severity] ?? 'none', alert.severity)}<span class="alert-title">${escapeHtml(alert.title)}</span></li>`,
  );
  const body = alerts.length === 0 ? empty('No alerts sent yet.') : `<ul class="rows">\n${rows.join('\n')}\n</ul>`;
  return `<section class="panel" aria-labelledby="alerts-title">
<h2 id="alerts-title">Recent alerts</h2>
${body}
</section>`;
}

/** The overview page (`/`): the usage cards, the history grid, the zones, the service and the alerts. */
export function renderOverviewPage(overview) {
  return `${usageSection(overview)}
${overview.usage.accounts.length === 0 ? '' : `${historySection(overview)}\n`}<div class="columns">
${zonesSection(overview)}
${serviceSection(overview)}
</div>
${alertsSection(overview)}`;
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
