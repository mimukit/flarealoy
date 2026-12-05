// The usage module as the platform store sees it: its name, its shipped migrations, and its one
// table with its export columns and row schema. The registry (src/node/modules.ts) lists it after
// the security module.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import type { StoreModule } from '../../../core/store.js';
import { EXPORT_TABLES, MIGRATIONS, USAGE_IMPORT_FROM } from './store-sql.js';

const sampleRow = z.strictObject({
  id: z.number().int().positive(),
  account_id: z.string().regex(/^[0-9a-f]{32}$/),
  metric: z.string().min(1),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sampled_at: z.string(),
  data_until: z.string(),
  used: z.number().int().nonnegative(),
  /** 0 when no limit applied. */
  limit_value: z.number().int().nonnegative(),
  /** A usage version 1 export has no kind; its samples are day samples. */
  kind: z.enum(['day', 'period']).default('day'),
});

export const usageModule: StoreModule = {
  name: 'usage',
  migrations: MIGRATIONS,
  importFrom: USAGE_IMPORT_FROM,
  tables: {
    usage_samples: { columns: EXPORT_TABLES.usage_samples, row: sampleRow },
  },
};
