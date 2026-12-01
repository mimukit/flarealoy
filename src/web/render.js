// The HTML of the web monitor page from the overview document (src/core/overview.ts). The server
// renders the first page with it (src/node/page.ts), and the browser (app.js) renders each poll
// with the same code, so both always agree. Plain JavaScript with no import, so the browser loads
// it as is: no bundler and no build step. Every value goes through escapeHtml. The output has no
// script, no style attribute and no event handler, because the CSP forbids them. The charts are
// empty <div class="chart"> elements that app.js fills.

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

/** The inner HTML of <main id="overview">. */
export function renderMain(overview) {
  return `${usageSection(overview)}
${overview.usage.accounts.length === 0 ? '' : `${historySection(overview)}\n`}<div class="columns">
${zonesSection(overview)}
${serviceSection(overview)}
</div>
${alertsSection(overview)}`;
}
