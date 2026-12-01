// The schema, the migrations, and every query of the usage samples, in the SQLite dialect, with the
// SampleStore port. One sample is one read of one metric of one account: the day total so far
// and the limit at that time. The Node adapter (src/modules/usage/node/samples-store.ts) runs the
// SQL on node:sqlite. Parameters are positional (`?`).
// Core module: no Node-only API here, so a Worker can run it.
import type { MetricId } from './limits.js';

/**
 * The migrations, in order. Migration i moves the schema from version i to version i + 1. Never
 * edit a migration that has shipped; add a new one. No foreign key to core_accounts: a removed
 * account keeps its history until the retention deletes it.
 */
export const MIGRATIONS: readonly string[] = [
  `
CREATE TABLE usage_samples (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  day TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  data_until TEXT NOT NULL,
  used INTEGER NOT NULL,
  limit_value INTEGER NOT NULL
);
CREATE INDEX usage_samples_account_metric_day ON usage_samples (account_id, metric, day);
`,
];

/**
 * Undoes every usage migration in one transaction, so a build without the usage module opens the
 * file again. The README gives it verbatim in "Roll back the usage module"; a test checks that.
 */
export const USAGE_ROLLBACK_SQL = `BEGIN IMMEDIATE;
DROP TABLE IF EXISTS usage_samples;
DELETE FROM meta WHERE key = 'schema_version.usage';
COMMIT;`;

/** The tables in export order, each with its columns in export order. */
export const EXPORT_TABLES = {
  usage_samples: ['id', 'account_id', 'metric', 'day', 'sampled_at', 'data_until', 'used', 'limit_value'],
} as const;

export const SAMPLE_SQL = {
  insert: `INSERT INTO usage_samples (account_id, metric, day, sampled_at, data_until, used, limit_value) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  lastDay: `SELECT max(day) AS day FROM usage_samples WHERE account_id = ? AND metric = ?`,
  deleteBefore: `DELETE FROM usage_samples WHERE sampled_at < ?`,
} as const;

/** One read of one metric of one account. */
export interface UsageSample {
  accountId: string;
  metric: MetricId;
  /** The UTC day the total counts, as YYYY-MM-DD. */
  day: string;
  /** ISO time of the read. */
  sampledAt: string;
  /** ISO time of the newest data in the read. */
  dataUntil: string;
  /** The day total up to dataUntil. */
  used: number;
  /** The limit that applied at the read. */
  limitValue: number;
}

/** The usage samples as the job sees them. */
export interface SampleStore {
  add(sample: UsageSample): void | Promise<void>;
  /** The day of the newest sample of an account and metric, or undefined. */
  lastDay(accountId: string, metric: string): string | undefined | Promise<string | undefined>;
  /** Deletes samples with sampled_at before `cutoff` (ISO); returns the count. */
  deleteBefore(cutoff: string): number | Promise<number>;
}

/**
 * The queries of the web monitor overview (src/modules/usage/core/overview.ts). Days are
 * YYYY-MM-DD text, so a text compare orders them.
 */
export const OVERVIEW_SQL = {
  /** The newest sample of each account and metric, of any day. */
  latest: `SELECT s.account_id, s.metric, s.day, s.sampled_at, s.data_until, s.used FROM usage_samples s
JOIN (SELECT max(id) AS id FROM usage_samples GROUP BY account_id, metric) m ON s.id = m.id
ORDER BY s.account_id, s.metric`,
  /** Every sample of the days from `?` on, for the day series. */
  recent: `SELECT account_id, metric, day, sampled_at, data_until, used FROM usage_samples WHERE day >= ?
ORDER BY account_id, metric, day, data_until, id`,
  /** The highest total of each day from `?` on. */
  daily: `SELECT account_id, metric, day, max(used) AS used FROM usage_samples WHERE day >= ?
GROUP BY account_id, metric, day ORDER BY account_id, metric, day`,
} as const;
