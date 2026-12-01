// Types of render.js, the page renderer the server and the browser share.
import type { Overview } from '../core/overview.js';

export function escapeHtml(value: unknown): string;
export function formatNumber(n: number): string;
export function formatTime(iso: string, today: string): string;
export function formatDuration(seconds: number): string;
export function updatedText(overview: Overview): string;
export function renderMain(overview: Overview): string;
