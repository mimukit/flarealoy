// The security section of the web monitor overview: every zone in core_zones with its account, the
// state of its last check by the security.diff job (the newest run_zones row of its name), the
// time of that run, and a link to the zone in the Cloudflare dashboard. The Node side
// (src/node/overview.ts) runs OVERVIEW_SQL and the core zones and accounts queries.
// Core module: no Node-only API here, so a Worker can run it.
import { z } from 'zod';
import type { Account } from '../../../core/accounts.js';
import type { CoreZone } from '../../../core/zones.js';

/** The ZoneState values a run records, plus `never checked` for a zone with no run row. */
export const ZONE_VIEW_STATES = ['in sync', 'drift', 'legacy', 'error', 'not managed', 'never checked'] as const;
export type ZoneViewState = (typeof ZONE_VIEW_STATES)[number];

export const zoneViewSchema = z.strictObject({
  name: z.string(),
  zoneId: z.string(),
  /** The Cloudflare account ID; null until a read of listZones fills it. */
  accountId: z.string().nullable(),
  /** The account label; null when no core_accounts row has the account ID. */
  account: z.string().nullable(),
  state: z.enum(ZONE_VIEW_STATES),
  /** The changes the last check found; null when never checked. */
  changes: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  /** The time of the run of the last check; null when never checked. */
  checkedAt: z.string().nullable(),
  /** https://dash.cloudflare.com/<account id>/<zone name>; null with no account ID. */
  url: z.string().nullable(),
});

export const securitySectionSchema = z.strictObject({ zones: z.array(zoneViewSchema) });

export type ZoneView = z.infer<typeof zoneViewSchema>;
export type SecuritySection = z.infer<typeof securitySectionSchema>;

/** One row of OVERVIEW_SQL.lastZoneStates. */
export interface ZoneStateRow {
  zone: string;
  state: string;
  changes: number;
  error: string | null;
  createdAt: string;
}

export interface SecurityOverviewInput {
  /** ZONES_SQL.list, ordered by name. */
  zones: readonly CoreZone[];
  accounts: readonly Pick<Account, 'accountId' | 'label'>[];
  /** OVERVIEW_SQL.lastZoneStates. */
  states: readonly ZoneStateRow[];
}

const DASHBOARD = 'https://dash.cloudflare.com';

const viewState = (state: string): ZoneViewState => ((ZONE_VIEW_STATES as readonly string[]).includes(state) ? (state as ZoneViewState) : 'error');

/** Builds the security section: every zone of `input.zones`, in that order. */
export function buildSecuritySection(input: SecurityOverviewInput): SecuritySection {
  const zones = input.zones.map((zone): ZoneView => {
    const accountId = zone.accountId === '' ? null : zone.accountId;
    const last = input.states.find((row) => row.zone === zone.name);
    return {
      name: zone.name,
      zoneId: zone.zoneId,
      accountId,
      account: input.accounts.find((a) => a.accountId === accountId)?.label ?? null,
      state: last === undefined ? 'never checked' : viewState(last.state),
      changes: last?.changes ?? null,
      error: last?.error ?? null,
      checkedAt: last?.createdAt ?? null,
      url: accountId === null ? null : `${DASHBOARD}/${encodeURIComponent(accountId)}/${encodeURIComponent(zone.name)}`,
    };
  });
  return { zones };
}
