// The browser side of the flarealoy web monitor. It reads the page type (data-page and
// data-account on <main>, and on the account page the tab and the range from the query) and the first overview from the JSON data block the server put in the
// page, draws the uPlot charts, asks /api/overview for new data every 60 seconds and renders the
// current page again with the same renderer as the server (render.js). A 401 means the
// session ended, so the page reloads to show the PIN screen. A Run now button sends POST /api/run
// and renders the new overview when the run ends. The filter box and the sortable column headers
// of the Accounts table work on the rendered rows, and keep their text and order across a re-render. The plan
// buttons of the Settings tab are disabled in the HTML; this file turns them on, sends
// POST /api/account-plan on a click and reloads the page. The theme toggle keeps its choice in
// localStorage. No inline script, style attribute or event handler: the CSP forbids them, so this
// file sets every style through the CSSOM.
import { accountRange, accountTab, formatTime, pageTitle, renderPageBody, renderServiceStatus, updatedText } from './render.js';

const POLL_MS = 60_000;
const THEME_KEY = 'flarealoy-theme';
const DAY_S = 86_400;
/** The height of each chart on the Usage tab, in CSS pixels; .chart in style.css matches it. */
const CHART_HEIGHT = 160;
const root = document.documentElement;

/** @type {any} The overview the page shows now. */
let overview = null;
/** @type {{ plot: any, observer: ResizeObserver }[]} */
let charts = [];
/** The jobs whose Run now request has not answered yet. */
const runningJobs = new Set();
/** The text of the filter box of the Accounts table. */
let filterText = '';
/** The sorted column of the Accounts table, by index, or null for the order of the data. */
let sort = null;

/** The page this document shows, from the attributes the server put on <main>. */
function readView() {
  const main = document.getElementById('page');
  const page = main?.getAttribute('data-page');
  if (page === 'account') {
    // The server read the same query, so the tab and the range of each re-render match the first HTML.
    const query = new URLSearchParams(window.location.search);
    return { page, accountId: main?.getAttribute('data-account') ?? '', tab: accountTab(query.get('tab')), range: accountRange(query.get('range')) };
  }
  if (page === 'service' || page === 'not-found') return { page };
  return { page: 'overview' };
}

const view = readView();

function readFirstOverview() {
  const block = document.getElementById('overview-data');
  if (block === null) return null;
  try {
    return JSON.parse(block.textContent ?? '');
  } catch {
    return null;
  }
}

// Theme

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function currentTheme() {
  const set = root.getAttribute('data-theme');
  if (set === 'dark' || set === 'light') return set;
  return darkQuery.matches ? 'dark' : 'light';
}

function labelToggle() {
  const button = document.getElementById('theme-toggle');
  if (button === null) return;
  button.setAttribute('aria-label', currentTheme() === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme');
}

function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch {
    // No localStorage: the choice holds until the page reloads.
  }
  labelToggle();
  drawCharts();
}

// Charts

function cssVar(name) {
  return getComputedStyle(root).getPropertyValue(name).trim();
}

/** 125000 -> "125k", for the narrow chart axes. */
function compact(n) {
  if (n >= 1e6) return `${trim(n / 1e6)}M`;
  if (n >= 1e3) return `${trim(n / 1e3)}k`;
  return String(n);
}

function trim(n) {
  return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
}

function axes(xValues, xSplits) {
  const stroke = cssVar('--muted');
  const grid = { stroke: cssVar('--grid'), width: 1 };
  const ticks = { show: false };
  return [
    { stroke, grid, ticks, values: xValues, splits: xSplits, size: 28, font: '11px system-ui, sans-serif' },
    { stroke, grid, ticks, values: (_u, splits) => splits.map(compact), size: 44, font: '11px system-ui, sans-serif' },
  ];
}

/** Draws "Limit 100k" over the right end of the dashed limit line. */
function limitLabel(limit) {
  return {
    hooks: {
      draw: [
        (u) => {
          const ratio = window.devicePixelRatio || 1;
          const y = u.valToPos(limit, 'y', true);
          const ctx = u.ctx;
          ctx.save();
          ctx.font = `${11 * ratio}px system-ui, sans-serif`;
          ctx.fillStyle = cssVar('--muted');
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(`Limit ${compact(limit)}`, u.bbox.left + u.bbox.width, y - 3 * ratio);
          ctx.restore();
        },
      ],
    },
  };
}

/** The top of the y scale: room over the highest value, and more when the limit label sits there. */
function yTop(top, limit) {
  if (top <= 0) return 1;
  return limit !== null && limit >= top ? top * 1.2 : top * 1.08;
}

/**
 * The limit line of the day charts: none for a Workers Paid metric, whose limit is the included
 * amount of the billing period, not of a day.
 */
function dayLimit(metric) {
  return metric.kind === 'period' ? null : metric.limit;
}

function toneColor(metric) {
  if (metric.stale) return cssVar('--old');
  return cssVar({ ok: '--ok', warn: '--warn', over: '--over', none: '--none' }[metric.state] ?? '--none');
}

/**
 * Today in the state color, the last 7 days in a lighter color over the whole day, and the limit
 * as a dashed line with its label, by hour UTC.
 */
function todayOptions(metric, width) {
  const limit = dayLimit(metric);
  const minutes = new Set([0, 1440]);
  for (const series of [metric.today, ...metric.lastDays]) for (const p of series.points) minutes.add(p.minute);
  const xs = [...minutes].sort((a, b) => a - b);
  const column = (series) => {
    const at = new Map(series.points.map((p) => [p.minute, p.used]));
    return xs.map((m) => (at.has(m) ? at.get(m) : null));
  };
  const data = [xs.map((m) => m / 60), ...metric.lastDays.map(column), column(metric.today)];
  const series = [{}, ...metric.lastDays.map((d) => ({ label: d.day, stroke: cssVar('--chart-past'), width: 1, spanGaps: true, points: { show: false } }))];
  series.push({ label: 'today', stroke: toneColor(metric), width: 2, spanGaps: true, points: { show: false } });
  let top = 0;
  for (const column of data.slice(1)) for (const v of column) if (v !== null && v > top) top = v;
  if (limit !== null) {
    data.push(xs.map(() => limit));
    series.push({ label: 'limit', stroke: cssVar('--chart-limit'), width: 1, dash: [4, 4], points: { show: false } });
    top = Math.max(top, limit);
  }
  return {
    options: {
      width,
      height: CHART_HEIGHT,
      legend: { show: false },
      cursor: { show: false },
      padding: [8, 28, 0, 0],
      scales: { x: { time: false, range: [0, 24] }, y: { range: [0, yTop(top, limit)] } },
      axes: axes((_u, splits) => splits.map((h) => `${String(h).padStart(2, '0')}:00 UTC`), () => [0, 6, 12, 18, 24]),
      series,
      plugins: limit === null ? [] : [limitLabel(limit)],
    },
    data,
  };
}

/** The split step in days of each daily range, so the x axis holds about 6 labels. */
const DAILY_STEP = { 7: 1, 30: 5, 90: 15 };

/** The highest total of each of the last `days` days (today included), with the limit, by UTC day. */
function dailyOptions(metric, width, days) {
  const limit = dayLimit(metric);
  const end = Date.parse(`${metric.today.day}T00:00:00Z`) / 1000;
  const start = end - (days - 1) * DAY_S;
  const daily = metric.daily.filter((d) => Date.parse(`${d.day}T00:00:00Z`) / 1000 >= start);
  const xs = daily.map((d) => Date.parse(`${d.day}T00:00:00Z`) / 1000);
  const data = [xs, daily.map((d) => d.used)];
  const series = [{}, { label: 'highest total', stroke: metric.stale ? cssVar('--old') : cssVar('--chart-history'), width: 2, points: { show: xs.length < 3, size: 5 } }];
  let top = Math.max(0, ...data[1]);
  if (limit !== null) {
    data.push(xs.map(() => limit));
    series.push({ label: 'limit', stroke: cssVar('--chart-limit'), width: 1, dash: [4, 4], points: { show: false } });
    top = Math.max(top, limit);
  }
  // Splits count back from today, so today always has a label.
  const step = (DAILY_STEP[days] ?? 15) * DAY_S;
  const splits = [];
  for (let t = end; t >= start; t -= step) splits.unshift(t);
  return {
    options: {
      width,
      height: CHART_HEIGHT,
      legend: { show: false },
      cursor: { show: false },
      padding: [8, 22, 0, 0],
      scales: { x: { time: false, range: [start, end] }, y: { range: [0, yTop(top, limit)] } },
      axes: axes(
        (_u, values) => values.map((t) => (t === end ? 'today' : new Date(t * 1000).toISOString().slice(5, 10))),
        () => splits,
      ),
      series,
      plugins: limit === null ? [] : [limitLabel(limit)],
    },
    data,
  };
}

function destroyCharts() {
  for (const chart of charts) {
    chart.observer.disconnect();
    chart.plot.destroy();
  }
  charts = [];
}

function drawCharts() {
  destroyCharts();
  if (overview === null || typeof window.uPlot !== 'function') return;
  for (const el of document.querySelectorAll('.chart[data-chart]')) {
    const account = overview.usage.accounts[Number(el.getAttribute('data-account'))];
    const metric = account?.metrics[Number(el.getAttribute('data-metric'))];
    if (metric === undefined) continue;
    const width = Math.max(el.clientWidth, 120);
    const days = Number(el.getAttribute('data-days'));
    const { options, data } = el.getAttribute('data-chart') === 'daily' ? dailyOptions(metric, width, days > 0 ? days : 90) : todayOptions(metric, width);
    const plot = new window.uPlot(options, data, el);
    const observer = new ResizeObserver(() => {
      const next = Math.max(el.clientWidth, 120);
      if (next !== plot.width) plot.setSize({ width: next, height: options.height });
    });
    observer.observe(el);
    charts.push({ plot, observer });
  }
}

// Data

function show(next) {
  overview = next;
  const updated = document.getElementById('updated');
  if (updated !== null) updated.textContent = updatedText(next);
  const status = document.getElementById('service-status');
  // The renderers escape every value, so the strings hold no markup from the data.
  if (status !== null) status.outerHTML = renderServiceStatus(next);
  document.title = pageTitle(next, view);
  const main = document.getElementById('page');
  const focused = document.activeElement?.id === 'accounts-filter' ? /** @type {HTMLInputElement} */ (document.activeElement) : null;
  const selection = focused === null ? null : [focused.selectionStart, focused.selectionEnd];
  // Keep the range list open across a re-render, as the reader left it.
  const pickerOpen = document.getElementById('range-picker')?.hasAttribute('open') ?? false;
  if (main !== null) main.innerHTML = renderPageBody(next, view);
  if (pickerOpen) document.getElementById('range-picker')?.setAttribute('open', '');
  restoreFilter(selection);
  arrangeTable();
  markRunning();
  markPlanControl();
  drawCharts();
}

// Filter and sort of the Accounts table

/** Puts the filter text back in the new filter box, and the focus and the caret when it had them. */
function restoreFilter(selection) {
  const input = document.getElementById('accounts-filter');
  if (!(input instanceof HTMLInputElement)) return;
  input.value = filterText;
  if (selection === null) return;
  input.focus();
  input.setSelectionRange(selection[0], selection[1]);
}

/** Hides the rows that do not hold the filter text, and orders the rows by the sorted column. */
function arrangeTable() {
  const table = document.getElementById('accounts-table');
  if (!(table instanceof HTMLTableElement)) return;
  const body = table.tBodies[0];
  if (body === undefined) return;
  const headers = [...table.tHead?.rows[0]?.cells ?? []];
  headers.forEach((th, index) => {
    if (!th.hasAttribute('data-sort-type')) return;
    if (sort?.column === index) th.setAttribute('aria-sort', sort.direction === 1 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });
  const rows = [...body.rows];
  if (sort !== null) {
    const { column, direction } = sort;
    const numeric = headers[column]?.getAttribute('data-sort-type') === 'number';
    const key = (row) => row.cells[column]?.getAttribute('data-sort') ?? '';
    const index = (row) => Number(row.getAttribute('data-index'));
    rows.sort((a, b) => {
      const order = numeric ? Number(key(a)) - Number(key(b)) : key(a).localeCompare(key(b), 'en', { sensitivity: 'base' });
      return order === 0 ? index(a) - index(b) : order * direction;
    });
  } else {
    rows.sort((a, b) => Number(a.getAttribute('data-index')) - Number(b.getAttribute('data-index')));
  }
  const needle = filterText.trim().toLowerCase();
  let shown = 0;
  for (const row of rows) {
    const match = needle === '' || (row.getAttribute('data-filter') ?? '').includes(needle);
    row.hidden = !match;
    if (match) shown += 1;
    body.append(row);
  }
  const noMatch = document.getElementById('accounts-no-match');
  if (noMatch !== null) noMatch.hidden = shown > 0;
}

/** A click on a sortable header: the first click sorts names A to Z and numbers high to low. */
function sortBy(th) {
  const column = th.cellIndex;
  const first = th.getAttribute('data-sort-type') === 'number' ? -1 : 1;
  sort = sort?.column === column ? { column, direction: -sort.direction } : { column, direction: first };
  arrangeTable();
}

/** Keeps the button of a job that runs now disabled across a re-render. */
function markRunning() {
  for (const button of document.querySelectorAll('button[data-run-job]')) {
    const running = runningJobs.has(button.getAttribute('data-run-job'));
    button.disabled = running;
    button.textContent = running ? 'Running…' : 'Run now';
  }
}

async function runJob(name) {
  if (runningJobs.has(name)) return;
  runningJobs.add(name);
  markRunning();
  setStatus(`Running ${name}…`);
  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ job: name }),
    });
    if (res.status === 401) {
      window.location.reload();
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    setStatus(body.run.status === 'ok' ? `${name} ran.` : `${name} failed: ${body.run.error}`);
  } catch (error) {
    setStatus(`${name} did not run: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    runningJobs.delete(name);
    await poll(true);
  }
}

/** True while a plan change waits for its answer; the plan buttons stay off until then. */
let planSending = false;

/** Turns on the plan buttons of the Settings tab, which the HTML has off for a page without scripts. */
function markPlanControl() {
  for (const button of document.querySelectorAll('button[data-plan-choice]')) button.disabled = planSending;
}

/** Sends a plan choice of the Settings tab, then reloads the page to show the new plan. */
async function setPlan(accountId, choice) {
  if (planSending) return;
  planSending = true;
  markPlanControl();
  const status = document.getElementById('plan-status');
  if (status !== null) status.textContent = 'Saving…';
  try {
    const res = await fetch('/api/account-plan', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ accountId, plan: choice }),
    });
    if (res.ok || res.status === 401) {
      window.location.reload();
      return;
    }
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  } catch (error) {
    planSending = false;
    markPlanControl();
    const text = `The plan did not change: ${error instanceof Error ? error.message : String(error)}`;
    const current = document.getElementById('plan-status');
    if (current !== null) current.textContent = text;
  }
}

function setStatus(text) {
  const status = document.getElementById('poll-status');
  if (status !== null) status.textContent = text;
}

let polling = false;
/** A poll that was asked for while another ran; it runs when that one ends. */
let pollAgain = false;

/** Reads the overview again. `keepStatus` leaves the status line of a Run now click. */
async function poll(keepStatus = false) {
  if (polling) {
    pollAgain = true;
    return;
  }
  polling = true;
  try {
    const res = await fetch('/api/overview', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (res.status === 401) {
      window.location.reload();
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    show(await res.json());
    if (!keepStatus) setStatus('');
  } catch {
    const at = new Date().toISOString();
    setStatus(`Update failed at ${formatTime(at, at)}; the next try is in 60 s.`);
  } finally {
    polling = false;
    if (pollAgain) {
      pollAgain = false;
      void poll(true);
    }
  }
}

function start() {
  labelToggle();
  document.getElementById('theme-toggle')?.addEventListener('click', toggleTheme);
  darkQuery.addEventListener('change', () => {
    labelToggle();
    drawCharts();
  });
  overview = readFirstOverview();
  markPlanControl();
  drawCharts();
  // One listener of each kind on <main>, because each poll replaces the rows and their buttons.
  const main = document.getElementById('page');
  main?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const th = target?.closest('th[data-sort-type]');
    if (th instanceof HTMLTableCellElement && target?.closest('button') !== null) {
      sortBy(th);
      return;
    }
    const planButton = target?.closest('button[data-plan-choice]');
    if (planButton instanceof HTMLButtonElement) {
      // The choice in use needs no request.
      if (!planButton.disabled && planButton.getAttribute('aria-pressed') !== 'true') void setPlan(planButton.getAttribute('data-account-id') ?? '', planButton.getAttribute('data-plan-choice') ?? '');
      return;
    }
    const button = target?.closest('button[data-run-job]');
    const name = button?.getAttribute('data-run-job');
    if (name) void runJob(name);
  });
  main?.addEventListener('input', (event) => {
    if (!(event.target instanceof HTMLInputElement) || event.target.id !== 'accounts-filter') return;
    filterText = event.target.value;
    arrangeTable();
  });
  // The browser may fill the filter box from its form history before this script runs.
  const input = document.getElementById('accounts-filter');
  if (input instanceof HTMLInputElement) filterText = input.value;
  arrangeTable();
  window.setInterval(() => void poll(), POLL_MS);
}

start();
