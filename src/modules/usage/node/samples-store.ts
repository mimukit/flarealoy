// Node-only adapter: the usage samples on the one flarealoy database (node:sqlite). The platform
// store (src/node/sqlite-store.ts) opens the file and runs the usage migration that creates
// usage_samples.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { SAMPLE_SQL, type SampleStore, type UsageSample } from '../core/store-sql.js';

type Row = Record<string, SQLInputValue>;

/** The SampleStore on node:sqlite: every call is synchronous. */
export interface SqliteSampleStore extends SampleStore {
  add(sample: UsageSample): void;
  lastDay(accountId: string, metric: string): string | undefined;
  deleteBefore(cutoff: string): number;
}

export function sqliteSampleStore(db: DatabaseSync): SqliteSampleStore {
  return {
    add(sample: UsageSample): void {
      db.prepare(SAMPLE_SQL.insert).run(sample.accountId, sample.metric, sample.day, sample.sampledAt, sample.dataUntil, sample.used, sample.limitValue, sample.kind ?? 'day');
    },
    lastDay(accountId: string, metric: string): string | undefined {
      const row = db.prepare(SAMPLE_SQL.lastDay).get(accountId, metric) as Row | undefined;
      return row?.day === null || row?.day === undefined ? undefined : (row.day as string);
    },
    deleteBefore(cutoff: string): number {
      return Number(db.prepare(SAMPLE_SQL.deleteBefore).run(cutoff).changes);
    },
  };
}
