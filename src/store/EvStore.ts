/**
 * EV time series (ev_samples) — one row per poll while the car is awake.
 *
 * raw coordinates never land here: `at_home` is 1/0/NULL, evaluated at poll
 * time by the geofence against the secret home location.
 */
import type { DatabaseSync } from 'node:sqlite';
import { lastRolledHourMs } from './SeriesRollupStore.js';
import {
  HOME_SITE,
  type EvSampleRow,
  type NewEvSample,
  type SiteId,
} from './types.js';

/**
 * Aliased to camelCase so the driver output *is* the EvSampleRow shape — no
 * Raw* mirror interface, no per-row mapper. The schema-pin test pins this
 * alias list to the DDL and the interface.
 */
const COLUMNS = [
  'id',
  'site_id AS siteId',
  'vehicle_id AS vehicleId',
  'ts_ms AS tsMs',
  'state',
  'charging_state AS chargingState',
  'soc_percent AS socPercent',
  'charge_limit_soc AS chargeLimitSoc',
  'charge_rate_kw AS chargeRateKw',
  'minutes_to_full AS minutesToFull',
  'charge_energy_added_kwh AS chargeEnergyAddedKwh',
  'at_home AS atHome',
].join(', ');

/** Insert one EV reading; returns the row id. */
export function insertSample(
  db: DatabaseSync,
  sample: NewEvSample,
  siteId: SiteId = HOME_SITE
): number {
  const result = db
    .prepare(
      `INSERT INTO ev_samples
         (site_id, vehicle_id, ts_ms, state, charging_state, soc_percent,
          charge_limit_soc, charge_rate_kw, minutes_to_full,
          charge_energy_added_kwh, at_home)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      siteId,
      sample.vehicleId,
      sample.tsMs,
      sample.state ?? null,
      sample.chargingState ?? null,
      sample.socPercent ?? null,
      sample.chargeLimitSoc ?? null,
      sample.chargeRateKw ?? null,
      sample.minutesToFull ?? null,
      sample.chargeEnergyAddedKwh ?? null,
      sample.atHome ?? null
    );
  return Number(result.lastInsertRowid);
}

/** Newest sample for a vehicle, or null (also the state-reconstruction read). */
export function latestSample(
  db: DatabaseSync,
  vehicleId: string,
  siteId: SiteId = HOME_SITE
): EvSampleRow | null {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM ev_samples
        WHERE site_id = ? AND vehicle_id = ?
        ORDER BY ts_ms DESC, id DESC LIMIT 1`
    )
    .get(siteId, vehicleId) as EvSampleRow | null | undefined;
  return row ?? null;
}

/**
 * Delete raw rows older than the retention window. Returns rows deleted.
 * (Both raw-sample tables share the retention policy; HomeBatteryStore.prune
 * covers the battery side.)
 *
 * Ordering safety: the cutoff is capped at the last rolled-up hour, so raw
 * samples are never deleted before the rollup builder has covered them —
 * with no rollups yet the plain retention cutoff applies.
 */
export function prune(
  db: DatabaseSync,
  retentionDays: number,
  nowMs: number,
  siteId: SiteId = HOME_SITE
): number {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error(`retentionDays must be >= 0 (got ${retentionDays})`);
  }
  const retentionCutoff = nowMs - retentionDays * 86_400_000;
  const cutoff = Math.min(retentionCutoff, lastRolledHourMs(db, siteId) ?? Infinity);
  const result = db
    .prepare('DELETE FROM ev_samples WHERE site_id = ? AND ts_ms < ?')
    .run(siteId, cutoff);
  return Number(result.changes);
}

/**
 * Samples for a vehicle within [fromMs, toMs], oldest first — the session
 * aggregation read (works across daemon restarts: state lives in the store,
 * never assumed in memory).
 */
export function samplesInRange(
  db: DatabaseSync,
  vehicleId: string,
  fromMs: number,
  toMs: number,
  siteId: SiteId = HOME_SITE
): EvSampleRow[] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM ev_samples
        WHERE site_id = ? AND vehicle_id = ? AND ts_ms >= ? AND ts_ms <= ?
        ORDER BY ts_ms, id`
    )
    .all(siteId, vehicleId, fromMs, toMs) as unknown as EvSampleRow[];
  return rows;
}
