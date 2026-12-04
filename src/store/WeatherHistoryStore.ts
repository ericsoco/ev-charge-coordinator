/**
 * Weather history — hourly rows upserted in place (past hours are final;
 * the daily backfill refreshes values and its stamp). Read path: the read
 * API's /api/weather range query.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  HOME_SITE,
  type NewWeatherHistory,
  type SiteId,
  type WeatherHistoryRow,
} from './types.js';

/**
 * Aliased to camelCase so the driver output *is* the WeatherHistoryRow
 * shape — no Raw* mirror interface, no per-row mapper. The schema-pin test
 * pins this alias list to the DDL and the interface.
 */
const COLUMNS = [
  'id',
  'site_id AS siteId',
  'hour_ts_ms AS hourTsMs',
  'weather_code AS weatherCode',
  'is_day AS isDay',
  'irradiance_wm2 AS irradianceWm2',
  'fetched_ts_ms AS fetchedTsMs',
].join(', ');

/**
 * Insert or refresh one batch of hourly rows atomically (own transaction —
 * do not call inside another). Empty input is a no-op. Returns rows touched.
 */
export function upsertHours(
  db: DatabaseSync,
  rows: readonly NewWeatherHistory[],
  fetchedTsMs: number,
  siteId: SiteId = HOME_SITE
): number {
  if (rows.length === 0) return 0;
  const statement = db.prepare(
    `INSERT INTO weather_history
       (site_id, hour_ts_ms, weather_code, is_day, irradiance_wm2, fetched_ts_ms)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, hour_ts_ms) DO UPDATE SET
       weather_code = excluded.weather_code,
       is_day = excluded.is_day,
       irradiance_wm2 = excluded.irradiance_wm2,
       fetched_ts_ms = excluded.fetched_ts_ms`
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      statement.run(
        siteId,
        row.hourTsMs,
        row.weatherCode ?? null,
        row.isDay ?? null,
        row.irradianceWm2 ?? null,
        fetchedTsMs
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return rows.length;
}

/** Hourly rows in [fromMs, toMs], ordered by hour; [] when none stored. */
export function readRange(
  db: DatabaseSync,
  fromMs: number,
  toMs: number,
  siteId: SiteId = HOME_SITE
): WeatherHistoryRow[] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM weather_history
        WHERE site_id = ? AND hour_ts_ms >= ? AND hour_ts_ms <= ?
        ORDER BY hour_ts_ms`
    )
    .all(siteId, fromMs, toMs) as unknown as WeatherHistoryRow[];
  return rows;
}
