// Types of render.js, the page renderer the server and the browser share.
import type { Overview } from '../core/overview.js';
import type { ZoneView } from '../modules/security/core/overview.js';
import type { UsageAccountView, UsageMetricView } from '../modules/usage/core/overview.js';

/**
 * The page a URL shows: the overview, one account, the service, or a not-found page. The account
 * page takes the raw `tab` and `range` query values; the renderer falls back to usage and today.
 */
export type PageView = { page: 'overview' } | { page: 'account'; accountId: string; tab?: string | undefined; range?: string | undefined } | { page: 'service' } | { page: 'not-found' };

export type AccountTab = 'usage' | 'zones' | 'alerts' | 'settings';
export type AccountRange = 'today' | '7d' | '30d' | '90d';

/** The CSS tone of a state: green, yellow, red, or grey for no verdict. */
export type StateTone = 'ok' | 'warn' | 'over' | 'none';

/** The CSS tone of the service state: green, red, or grey when no job has run. */
export type ServiceTone = 'ok' | 'over' | 'none';

export function escapeHtml(value: unknown): string;
export function formatNumber(n: number): string;
export function formatTime(iso: string, today: string): string;
export function formatDuration(seconds: number): string;
/** Seconds as "21d 9h" from one day on, else as formatDuration. */
export function formatResetsIn(seconds: number): string;
/** 2400000 -> "2.4M". */
export function formatCompact(n: number): string;
export function formatBytes(bytes: number): string;
export function formatAmount(metric: Pick<UsageMetricView, 'unit'>, n: number): string;
export function formatCost(usd: number): string;
export function updatedText(overview: Overview): string;
export function serviceState(overview: Overview): ServiceTone;
export function serviceStateText(overview: Overview): string;
export function renderServiceStatus(overview: Overview): string;
export function renderHeader(overview: Overview): string;
export function findAccount(overview: Overview, accountId: string): UsageAccountView | undefined;
export function pageTitle(overview: Overview, view: PageView): string;
/** The metric columns of the Accounts table, in METRICS order. */
export const OVERVIEW_METRICS: readonly { metric: string; name: string; icon: string }[];
/** The metric of the Other column: the highest percent among the metrics with no column of their own. */
export function otherMetric(account: UsageAccountView): UsageMetricView | undefined;
/** True when the plan of an auto account waits for the next usage.check run. */
export function planPending(account: UsageAccountView): boolean;
export function accountRowState(account: UsageAccountView, zones: readonly ZoneView[]): StateTone;
export function renderOverviewPage(overview: Overview): string;
export const ACCOUNT_TABS: readonly { id: AccountTab; name: string; icon: string }[];
export const ACCOUNT_RANGES: readonly { id: AccountRange; name: string; days: number | null }[];
export function accountTab(value: string | null | undefined): AccountTab;
export function accountRange(value: string | null | undefined): AccountRange;
export function accountStateText(account: UsageAccountView, zones: readonly ZoneView[]): string;
export function accountAlerts(overview: Overview, account: UsageAccountView): Overview['service']['alerts'];
export function renderAccountPage(overview: Overview, accountId: string, tab?: string | null, range?: string | null): string;
/** An interval text (`15m`, `1d`) in words ("every 15 min", "daily"); null stays null. */
export function scheduleText(interval: string | null | undefined): string | null;
/** One row of the jobs table of the service page. */
export interface ServiceJobRow {
  name: string;
  run: Overview['service']['jobs'][number] | null;
  interval: string | null;
  runnable: boolean;
}
export function serviceJobs(overview: Overview): ServiceJobRow[];
export function renderServicePage(overview: Overview): string;
export function renderNotFoundPage(overview: Overview): string;
export function renderPageBody(overview: Overview, view: PageView): string;
