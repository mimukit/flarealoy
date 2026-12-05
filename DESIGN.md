---
version: alpha
name: flarealoy web monitor
description: The design system of the Flarealoy web monitor, the read-only page that `flarealoy run` serves on the tailnet. Tokens come from the :root block of src/web/style.css.
colors:
  primary: "#5a5fd6"
  background: "#eef0f3"
  surface: "#ffffff"
  surface-raised: "#f6f7f9"
  border: "#d9dde3"
  on-surface: "#15181d"
  muted: "#5b636e"
  focus: "#3b5bdb"
  track: "#e3e6eb"
  ok: "#1f9d4c"
  ok-bg: "#d8f3e1"
  ok-text: "#0f5c2b"
  warn: "#d9a400"
  warn-bg: "#fbefc2"
  warn-text: "#6b4f00"
  error: "#dc3b3b"
  error-bg: "#fbdcdc"
  error-text: "#8a1c1c"
  none: "#7b8490"
  none-bg: "#e6e9ee"
  none-text: "#3d444d"
  old: "#8a929c"
  primary-dark: "#8b8ff7"
  background-dark: "#0d0f13"
  surface-dark: "#15181e"
  surface-raised-dark: "#1b1f26"
  border-dark: "#2a2f38"
  on-surface-dark: "#e8eaee"
  muted-dark: "#9aa2ad"
  ok-dark: "#3cc46a"
  ok-bg-dark: "#1d4d2d"
  ok-text-dark: "#b8f0c9"
  warn-dark: "#f2c230"
  warn-bg-dark: "#4d3f0f"
  warn-text-dark: "#fbe7a6"
  error-dark: "#f06060"
  error-bg-dark: "#5a1f22"
  error-text-dark: "#ffd0d0"
  none-dark: "#8a929c"
  none-bg-dark: "#2a2f38"
  none-text-dark: "#c9ced6"
  old-dark: "#6f7782"
typography:
  headline-display:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 1.75rem
    fontWeight: 800
    lineHeight: 1.2
  headline-lg:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 1.4rem
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 1.15rem
    fontWeight: 700
    lineHeight: 1.2
  numeric-md:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 1.05rem
    fontWeight: 600
    lineHeight: 1.45
    fontFeature: '"tnum"'
  body-md:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: '"tnum"'
  body-sm:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 0.85rem
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: '"tnum"'
  label-sm:
    fontFamily: Inter, Segoe UI, system-ui, -apple-system, sans-serif
    fontSize: 0.8rem
    fontWeight: 600
    lineHeight: 1.2
rounded:
  sm: 4px
  md: 6px
  lg: 8px
  xl: 10px
spacing:
  xs: 0.35rem
  sm: 0.5rem
  md: 0.75rem
  lg: 1rem
  xl: 1.25rem
  page-max-width: 1280px
components:
  page:
    backgroundColor: "{colors.background}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
  page-dark:
    backgroundColor: "{colors.background-dark}"
    textColor: "{colors.on-surface-dark}"
    typography: "{typography.body-md}"
  header-brand:
    textColor: "{colors.on-surface}"
    typography: "{typography.headline-lg}"
  pin-brand:
    textColor: "{colors.on-surface}"
    typography: "{typography.headline-display}"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  panel-dark:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-surface-dark}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  panel-title:
    textColor: "{colors.on-surface}"
    typography: "{typography.headline-md}"
  panel-subtitle:
    textColor: "{colors.muted}"
    typography: "{typography.body-sm}"
  panel-subtitle-dark:
    textColor: "{colors.muted-dark}"
    typography: "{typography.body-sm}"
  pin-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    padding: "{spacing.xl}"
  table-header:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.muted}"
    typography: "{typography.label-sm}"
    padding: "{spacing.sm}"
  table-header-dark:
    backgroundColor: "{colors.surface-raised-dark}"
    textColor: "{colors.muted-dark}"
    typography: "{typography.label-sm}"
    padding: "{spacing.sm}"
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    padding: "{spacing.sm}"
  table-row-hover:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
  table-row-hover-dark:
    backgroundColor: "{colors.surface-raised-dark}"
    textColor: "{colors.on-surface-dark}"
  table-cell-number:
    textColor: "{colors.on-surface}"
    typography: "{typography.numeric-md}"
  tab-bar:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.muted}"
    rounded: "{rounded.lg}"
    padding: "{spacing.xs}"
  tab-bar-dark:
    backgroundColor: "{colors.surface-raised-dark}"
    textColor: "{colors.muted-dark}"
    rounded: "{rounded.lg}"
    padding: "{spacing.xs}"
  tab-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
  tab-active-dark:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-surface-dark}"
    rounded: "{rounded.md}"
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    height: 36px
  button-hover:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
  button-small:
    typography: "{typography.label-sm}"
    rounded: "{rounded.md}"
    height: 28px
  button-primary:
    backgroundColor: "{colors.on-surface}"
    textColor: "{colors.background}"
    rounded: "{rounded.md}"
    height: 36px
  button-primary-dark:
    backgroundColor: "{colors.on-surface-dark}"
    textColor: "{colors.background-dark}"
    rounded: "{rounded.md}"
    height: 36px
  focus-ring:
    textColor: "{colors.focus}"
  focus-ring-dark:
    textColor: "{colors.primary-dark}"
  badge-ok:
    backgroundColor: "{colors.ok-bg}"
    textColor: "{colors.ok-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-ok-dark:
    backgroundColor: "{colors.ok-bg-dark}"
    textColor: "{colors.ok-text-dark}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-warn:
    backgroundColor: "{colors.warn-bg}"
    textColor: "{colors.warn-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-warn-dark:
    backgroundColor: "{colors.warn-bg-dark}"
    textColor: "{colors.warn-text-dark}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-error:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-error-dark:
    backgroundColor: "{colors.error-bg-dark}"
    textColor: "{colors.error-text-dark}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-none:
    backgroundColor: "{colors.none-bg}"
    textColor: "{colors.none-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  badge-none-dark:
    backgroundColor: "{colors.none-bg-dark}"
    textColor: "{colors.none-text-dark}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  state-dot-ok:
    backgroundColor: "{colors.ok}"
    size: 8px
  state-dot-ok-dark:
    backgroundColor: "{colors.ok-dark}"
    size: 8px
  state-dot-warn:
    backgroundColor: "{colors.warn}"
    size: 8px
  state-dot-warn-dark:
    backgroundColor: "{colors.warn-dark}"
    size: 8px
  state-dot-error:
    backgroundColor: "{colors.error}"
    size: 8px
  state-dot-error-dark:
    backgroundColor: "{colors.error-dark}"
    size: 8px
  state-dot-none:
    backgroundColor: "{colors.none}"
    size: 8px
  state-dot-none-dark:
    backgroundColor: "{colors.none-dark}"
    size: 8px
  meter-track:
    backgroundColor: "{colors.track}"
    rounded: "{rounded.md}"
    height: 8px
  meter-track-dark:
    backgroundColor: "{colors.border-dark}"
    rounded: "{rounded.md}"
    height: 8px
  meter-old:
    backgroundColor: "{colors.old}"
  meter-name:
    textColor: "{colors.muted}"
  meter-name-dark:
    textColor: "{colors.muted-dark}"
  plan-pill:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.md}"
  plan-pill-dark:
    backgroundColor: "{colors.surface-raised-dark}"
    textColor: "{colors.on-surface-dark}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.md}"
  plan-option:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    height: 36px
  plan-option-selected:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    height: 36px
  plan-option-selected-dark:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.on-surface-dark}"
    rounded: "{rounded.md}"
    height: 36px
  meter-old-dark:
    backgroundColor: "{colors.old-dark}"
  divider:
    backgroundColor: "{colors.border}"
    height: 1px
  divider-dark:
    backgroundColor: "{colors.border-dark}"
    height: 1px
---

# flarealoy web monitor

## Overview

The web monitor is a quiet operations screen for one owner. It answers three questions in one window: which account is near a Cloudflare limit, which zone is not on the baseline, and whether the service jobs work. The layout follows the pattern of Beszel: an overview of compact tables, and one detail page with tabs for each item. Flarealoy keeps its own tokens; Beszel is a layout reference, not a look to copy.

The page has three page types:

- Overview (`/`): the Accounts table under one filter box. Each account row carries its usage and the state of its zones; the zone list itself is on the account page.
- Account page (`/account/<accountId>`): a header panel, a range picker (Usage tab only), and the tabs Usage, Zones, Alerts and Settings.
- Service page (`/service`): the jobs table with Run now, and the recent alerts table.

Every page shares one header: the brand, "Updated HH:MM UTC", the service status item, the theme toggle and Log out. The PIN screen is the only page without the header.

The data is dense and numeric, so the design uses neutral surfaces, one accent color, and color only for state. A reader finds the problem by its color and confirms it by its text.

## Colors

The palette has three groups.

- Neutrals: `background`, `surface`, `surface-raised`, `border`, `on-surface` and `muted`. They carry almost all of the page, and the plan pill uses only them.
- Accent: `primary` marks the chart line of the 90-day history. The primary button is neutral: `on-surface` with `background` text, so black on white in the dark theme. The active tab uses `on-surface` text on a `surface` block, as the `tab-active` token says. The selected option of the plan control takes the same look, plus an `on-surface` border and a checkmark. Do not use it for state.
- State: `ok` (green), `warn` (yellow), `error` (red), `none` (grey, no verdict) and `old` (grey, data older than 30 minutes). Each state has a strong color for dots, meters and chart lines, a `-bg` and a `-text` color for badges.

The state rules come from plan 0006 and do not change:

- Usage: green under 70%, yellow from 70% to under 100%, red at 100% or more.
- Zones: green for in sync, yellow for drift or legacy, red for error, grey for not managed or never checked.
- Jobs: green for ok, red for failed.
- Alerts: grey for info, yellow for warning, red for critical. Info is not green, because green means a good state.
- Old data turns grey, whatever its percent.

Every state color comes with a text label (a badge, the word next to a dot, or the percent). Never show a state by color alone.

The strong state colors (`ok`, `warn`, `error`) fail contrast as text on `surface`. Use them for dots, meters and lines only. For text, use the `-text` color on the `-bg` color, as the badges do.

The chart colors are in `src/web/style.css` as CSS variables, because they use alpha: `--chart-past` for the lines of the last 7 days, `--grid` for the grid lines, `--chart-limit` for the limit line, and `--chart-history` (the `primary` value) for the daily highest totals. The line of today takes the state color of the metric.

## Typography

One family: Inter, with the system UI fonts as fallback. Numbers use tabular figures on the whole page (`font-variant-numeric: tabular-nums` on `body`), so columns of numbers line up.

- `headline-display`: the brand on the PIN screen only.
- `headline-lg`: the brand in the header, and the item name on a detail page.
- `headline-md`: panel titles and section titles.
- `numeric-md`: a number a reader looks for first, such as "20,708 / 100,000".
- `body-md`: table cells and normal text. The base size is 15px.
- `body-sm`: subtitles, times, "data until" and the empty line of a panel.
- `label-sm`: badges, table headers and small buttons.

Use sentence case for titles, table headers, tab names and buttons.

## Layout

The page content has a maximum width of `page-max-width` (1280px) and is centered. The spacing scale is `xs` 0.35rem, `sm` 0.5rem, `md` 0.75rem, `lg` 1rem and `xl` 1.25rem. Use `lg` between panels and inside panels, `md` between items of a group, and `sm` for the cell padding of tables.

Structure rules:

- A list of items is a table, one row per item. Do not show a list of items as a grid of cards.
- A group of related content is a panel: a title, an optional subtitle, and the content.
- The parts of one item are tabs on its detail page. The tab bar sits inside the header panel of the detail page, under the meta line, and spans the panel width. Each tab has an icon and a name.
- A detail page starts with a header panel: the item name, a meta line of facts separated by thin vertical rules (state dot and text, plan, counts, times), and on the right the range picker.
- Charts sit in panels in a grid of two columns on a wide screen and one column under 760px.
- Do not add a table to the overview unless each row has numbers a reader scans. A list of items with only a state belongs on a detail page, summed up as a count in its parent row.
- Do not put a chart on the overview. The overview shows a number and a meter for each value, and the chart is one click away on the detail page.
- Tabs and the range picker are links with query parameters (`?tab=`, `?range=`), so every view can be linked and reloaded.

Tables:

- The first column names the item, with a state dot before the name, and links to its detail page.
- Number columns are right-aligned or left-aligned with tabular figures, never centered.
- A percent column shows the number and a small meter of 8px height in the state color.
- A total with no limit (Hyperdrive on Workers Paid) shows a compact total, such as `2.4M`, over `no limit` in `muted`, with no meter.
- The Other column of the Accounts table holds the metrics that have no column of their own (Workers CPU time, D1, Durable Objects and Queues). It shows the one with the highest percent: its name in `meter-name` style (0.75rem, `muted`) over its percent and meter. With no such metric, it shows `no data`.
- The Resets in column counts to the reset of the account's limits: the next 00:00 UTC on Free, the end of the billing period on Workers Paid. It shows `9h 28m` under one day and `21d 9h` from one day on.
- A sortable column header has a sort icon, and a click sorts the table.
- A row has a hover background of `surface-raised` on a device with a fine pointer.
- On a narrow screen, a wide table scrolls sideways inside its panel, and the first column stays in place. The page itself never scrolls sideways.

## Elevation & Depth

The page has no shadows. Depth comes from the surface layers: `background` for the page, `surface` for panels, `surface-raised` for table headers, the tab bar and hover states. A 1px `border` line separates a panel from the page and a row from the next row.

## Shapes

- `sm` (4px): badges.
- Round: state dots (`border-radius: 50%` in the CSS).
- `md` (6px): buttons, inputs, the active tab and meters.
- `lg` (8px): panels and the tab bar.
- `xl` (10px): the PIN card only.

## Components

- Header: one row, the brand on the left, then "Updated HH:MM UTC" in `muted`; on the right the service status item, the theme toggle (an icon button) and Log out (a button).
- Service status item: a state dot and the word "Service". Green when the last run of every job is ok, red when one failed. It links to `/service`.
- Panel: `surface`, a 1px border, `lg` corners and `lg` padding.
- Table: a header row in `table-header` style with an icon and a name for each column; body rows in `table-row` style, separated by a 1px border.
- Tab bar: `surface-raised` with `xs` padding; the active tab is a `surface` block with `md` corners and the text in `on-surface`. Inactive tabs use `muted` text. The account page has four tabs: Usage, Zones, Alerts and Settings (a gear icon).
- Badge: `label-sm` text on its `-bg` color, `sm` corners, one word or two ("In sync", "Drift", "Failed").
- State dot: 8px, round, in the strong state color, always next to a text.
- Meter: a native `<progress>` element, 8px high, `track` background, the fill in the state color, `old` when the data is old.
- Plan pill: the word `Paid` or `Free` in `label-sm`, `on-surface` text on `surface-raised`, a 1px `border` line and `md` corners. The plan is a fact, not a state, so the pill is neutral and never takes a state color. It has one style in the Plan column of the overview and on the meta line of the account page. A plan set by hand looks the same; only the Settings tab shows the source.
- Plan control: the Plan panel of the Settings tab. It holds a row of three buttons (Auto, Free, Paid) in `button` style, each at least 6rem wide. The choice in use has `aria-pressed="true"`, the look of the active tab (`on-surface` text on `surface`, an `on-surface` border with a 1px inset ring) and a checkmark icon before its name. It never uses `primary` or green. The buttons are disabled in the HTML and `src/web/app.js` turns them on, so a page without scripts shows the values read-only with a `<noscript>` line. A status line under the buttons shows a failed change in `muted`.
- Facts list: a `<dl>` under the plan control, one line per fact, the term in bold with a colon (Cloudflare, Source, Period ends). The detection error shows under the Cloudflare fact in `error-text` at `body-sm` size, next to the words "not detected".
- Button: `surface` with a border, 36px high, 44px on a touch screen. `button-small` (28px) is for Run now in a table row. `button-primary` is for the PIN form only.
- PIN screen: a 360px `pin-card` in the middle of the page, on a dot grid of 20px that fades out toward the edges (the `--pin-dot` CSS variable). The card holds the logo mark (a shield with a flame, in `on-surface`), the brand, "Cloudflare monitor", the PIN label and field, and Unlock. An eye button in the field shows or hides the PIN; `src/web/pin.js` shows it, so a page without scripts has no dead button. The PIN screen uses no accent color and shows no service data, because it has no session.
- Range picker: a button with a clock icon and the range name, which opens a list of the four ranges as links.
- Filter box: one text input above the tables, with the placeholder "Filter…".
- Empty state: one line of `body-sm` text in `muted` that says why the panel is empty, for example "No usage data yet: usage.check has not run".
- External link: an arrow icon after the text, `target="_blank"` and `rel="noopener noreferrer"`.

Icons are inline SVG in the HTML, 16px, with `stroke="currentColor"`. The page loads no icon font and nothing from a CDN.

## Do's and Don'ts

Do:

- Show every time in UTC with the suffix `UTC`, because the limits reset at 00:00 UTC.
- Put a text label next to every state color.
- Keep one header and one page width on every page.
- Write UI text in plain words. Name the cause in an empty or error state ("security.diff failed: the database holds no baseline").
- Use the `example.com` hosts and `example-*` labels in mockups, tests and screenshots.

Don't:

- Don't add a card per metric or a chart per metric to the overview.
- Don't use `primary` for a state, or a state color for decoration.
- Don't use the strong state colors as text on a panel.
- Don't add a write action except Run now and the plan control of the Settings tab, which writes the flarealoy database only, never Cloudflare. Apply, restore, limit overrides and the other account edits stay in the CLI.
- Don't add inline scripts, style attributes or outside sources; the CSP is `default-src 'self'`.
- Don't show a real account ID, zone name or client name in any committed file, snapshot or mockup.

## Motion

Motion is minimal. Buttons change their background in 120ms with `ease-out`. Nothing else moves, except a chart that redraws after a poll. With `prefers-reduced-motion: reduce`, the page has no transition.

## Dark Mode

The page has a light and a dark theme. With no stored choice, it follows `prefers-color-scheme`. The theme toggle stores the choice in `localStorage` and sets `data-theme` on the root element. Each color token with the suffix `-dark` is the value of the same role in the dark theme; the CSS variable names do not change between themes. Dark mode has the same contrast rules as light mode.

_Extracted from `main`@`657a8a2` on 2026-12-01. Updated for plan 0008 (the plan pill, the Other column and the Settings tab) on 2026-12-05._
