// Types of render.js, the page renderer the server and the browser share.
import type { Overview } from '../core/overview.js';
import type { ZoneView } from '../modules/security/core/overview.js';
import type { UsageAccountView } from '../modules/usage/core/overview.js';

/** The page a URL shows: the overview, one account, the service, or a not-found page. */
export type PageView = { page: 'overview' } | { page: 'account'; accountId: string } | { page: 'service' } | { page: 'not-found' };

/** The CSS tone of a state: green, yellow, red, or grey for no verdict. */
export type StateTone = 'ok' | 'warn' | 'over' | 'none';

/** The CSS tone of the service state: green, red, or grey when no job has run. */
export type ServiceTone = 'ok' | 'over' | 'none';

export function escapeHtml(value: unknown): string;
export function formatNumber(n: number): string;
export function formatTime(iso: string, today: string): string;
export function formatDuration(seconds: number): string;
export function updatedText(overview: Overview): string;
export function serviceState(overview: Overview): ServiceTone;
export function serviceStateText(overview: Overview): string;
export function renderServiceStatus(overview: Overview): string;
export function renderHeader(overview: Overview): string;
export function findAccount(overview: Overview, accountId: string): UsageAccountView | undefined;
export function pageTitle(overview: Overview, view: PageView): string;
/** The metric columns of the Accounts table, in METRICS order. */
export const OVERVIEW_METRICS: readonly { metric: string; name: string; icon: string }[];
export function accountRowState(account: UsageAccountView, zones: readonly ZoneView[]): StateTone;
export function renderOverviewPage(overview: Overview): string;
export function renderAccountPage(overview: Overview, accountId: string): string;
export function renderServicePage(overview: Overview): string;
export function renderNotFoundPage(overview: Overview): string;
export function renderPageBody(overview: Overview, view: PageView): string;
